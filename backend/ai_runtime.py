"""Unified OpenAI-compatible AI Runtime with structured output validation, repair retry, and tracing."""

from __future__ import annotations

import html
import json
import os
import random
import re
import time
import unicodedata
import uuid
from typing import Any, Callable, Optional, TypeVar
from urllib.parse import urlparse

from pydantic import BaseModel, ValidationError

from backend import http_client

T = TypeVar("T", bound=BaseModel)

DEFAULT_BASE_URL = "https://api.openai.com/v1"
DEFAULT_MODEL = "gpt-4o-mini"

# USD per 1M tokens: (input_per_1m, output_per_1m)
_MODEL_PRICING_USD_PER_1M: dict[str, tuple[float, float]] = {
    "deepseek-chat": (0.27, 1.10),
    "deepseek-reasoner": (0.55, 2.19),
    "gpt-4o-mini": (0.15, 0.60),
    "gpt-4o": (2.50, 10.00),
    "gpt-4.1-mini": (0.40, 1.60),
    "gpt-4.1-nano": (0.10, 0.40),
    "gemini-2.5-flash": (0.15, 0.60),
    "gemini-2.0-flash": (0.10, 0.40),
    "qwen-vl-max": (0.40, 1.20),
    "qwen-plus": (0.30, 0.90),
}

_JSON_OBJECT_ONLY_HOSTS = frozenset({"api.deepseek.com"})
_RETRYABLE_STATUS_CODES = frozenset({429, 500, 502, 503, 504})
_VISION_REJECT_STATUS_CODES = frozenset({400, 404, 415, 422})


def is_local_endpoint(base_url: str) -> bool:
    try:
        host = (urlparse(base_url).hostname or "").lower()
    except ValueError:
        return False
    return host in {"127.0.0.1", "localhost", "::1"} or host.endswith(".local")


def sanitize_untrusted_text(value: Any, *, max_len: int = 160) -> str:
    """Clean untrusted external text before placing inside <untrusted_data> XML tags."""
    if value is None:
        return ""
    raw = str(value)
    cleaned_chars = [
        " " if ch in ("\r", "\n", "\t") else ch
        for ch in raw
        if unicodedata.category(ch) not in ("Cc", "Cf") or ch in ("\r", "\n", "\t")
    ]
    collapsed = re.sub(r"\s+", " ", "".join(cleaned_chars)).strip()
    if max_len > 0 and len(collapsed) > max_len:
        cutoff = max(1, max_len - 3)
        collapsed = collapsed[:cutoff].rstrip() + "..."
    return html.escape(collapsed, quote=False)


def wrap_untrusted_xml(tag: str, value: Any, *, max_len: int = 160, field: str = "") -> str:
    safe = sanitize_untrusted_text(value, max_len=max_len)
    if field:
        return f'<{tag} field="{sanitize_untrusted_text(field, max_len=48)}">{safe}</{tag}>'
    return f"<{tag}>{safe}</{tag}>"


def estimate_cost_usd(
    model: str,
    prompt_tokens: int,
    completion_tokens: int,
    *,
    base_url: str = "",
) -> float:
    if base_url and is_local_endpoint(base_url):
        return 0.0
    norm = (model or "").strip().lower()
    rates = None
    for prefix, price in _MODEL_PRICING_USD_PER_1M.items():
        if norm == prefix or norm.startswith(prefix):
            rates = price
            break
    if rates is None:
        rates = (0.25, 1.00)
    in_cost = (max(0, int(prompt_tokens)) / 1_000_000.0) * rates[0]
    out_cost = (max(0, int(completion_tokens)) / 1_000_000.0) * rates[1]
    return round(in_cost + out_cost, 6)


def infer_provider_name(base_url: str) -> str:
    try:
        host = (urlparse(base_url).hostname or "").lower()
    except ValueError:
        return "openai_compatible"
    if is_local_endpoint(base_url):
        return "local_ollama"
    if "deepseek" in host:
        return "deepseek"
    if "generativelanguage.googleapis.com" in host or "google" in host:
        return "gemini"
    if "dashscope" in host or "aliyun" in host:
        return "qwen"
    if "openai.com" in host:
        return "openai"
    return host or "openai_compatible"


def resolve_runtime_config(override: dict[str, Any] | None = None) -> dict[str, Any]:
    """Resolve OpenAI-compatible runtime config from agent_config + environment variables."""
    from backend import mv_scout as mv_scout_mod

    cfg = mv_scout_mod.load_agent_config()
    if not cfg.get("api_key") and not is_local_endpoint(str(cfg.get("base_url") or "")):
        deepseek_key = os.environ.get("DEEPSEEK_API_KEY", "").strip()
        openai_key = os.environ.get("OPENAI_API_KEY", "").strip()
        gemini_key = os.environ.get("GEMINI_API_KEY", "").strip()
        if deepseek_key:
            cfg["base_url"] = os.environ.get("DEEPSEEK_BASE_URL", "https://api.deepseek.com/v1").strip().rstrip("/")
            cfg["api_key"] = deepseek_key
            cfg["model"] = os.environ.get("DEEPSEEK_MODEL", "deepseek-chat").strip()
            cfg["vision_enabled"] = False
        elif openai_key:
            cfg["base_url"] = os.environ.get("OPENAI_BASE_URL", DEFAULT_BASE_URL).strip().rstrip("/")
            cfg["api_key"] = openai_key
            cfg["model"] = os.environ.get("OPENAI_MODEL", DEFAULT_MODEL).strip()
        elif gemini_key:
            cfg["base_url"] = "https://generativelanguage.googleapis.com/v1beta/openai"
            cfg["api_key"] = gemini_key
            cfg["model"] = os.environ.get("GEMINI_MODEL", "gemini-2.5-flash").strip()

    if override:
        for k, v in override.items():
            if v is not None:
                cfg[k] = v
    cfg["provider_mode"] = "api"
    return cfg


def is_runtime_configured(cfg: dict[str, Any]) -> bool:
    base_url = str(cfg.get("base_url") or "").strip()
    model = str(cfg.get("model") or "").strip()
    api_key = str(cfg.get("api_key") or "").strip()
    if not base_url or not model:
        return False
    return bool(api_key) or is_local_endpoint(base_url)


def extract_json_object(text: str) -> Optional[dict[str, Any]]:
    cleaned = (text or "").strip()
    if not cleaned:
        return None
    fence = re.search(r"```(?:json)?\s*(\{.*?\})\s*```", cleaned, re.S)
    if fence:
        cleaned = fence.group(1)
    else:
        start = cleaned.find("{")
        end = cleaned.rfind("}")
        if start != -1 and end > start:
            cleaned = cleaned[start : end + 1]
    try:
        parsed = json.loads(cleaned)
        return parsed if isinstance(parsed, dict) else None
    except Exception:
        return None


def _build_openai_strict_schema(schema_cls: type[BaseModel]) -> dict[str, Any]:
    raw = schema_cls.model_json_schema()

    def _patch(node: Any) -> Any:
        if isinstance(node, dict):
            patched = {k: _patch(v) for k, v in node.items()}
            if patched.get("type") == "object" and "properties" in patched:
                patched["additionalProperties"] = False
                patched["required"] = list(patched["properties"].keys())
            return patched
        if isinstance(node, list):
            return [_patch(item) for item in node]
        return node

    return _patch(raw)


def _prefers_json_object_mode(base_url: str) -> bool:
    try:
        host = (urlparse(base_url).hostname or "").lower()
    except ValueError:
        return False
    return host in _JSON_OBJECT_ONLY_HOSTS or is_local_endpoint(base_url)


def _strip_vision_parts(messages: list[dict[str, Any]]) -> tuple[list[dict[str, Any]], bool]:
    stripped = False
    out: list[dict[str, Any]] = []
    for msg in messages:
        content = msg.get("content")
        if isinstance(content, list):
            text_chunks = [
                str(part.get("text") or "")
                for part in content
                if isinstance(part, dict) and part.get("type") == "text"
            ]
            has_image = any(
                isinstance(part, dict) and part.get("type") == "image_url" for part in content
            )
            if has_image:
                stripped = True
            out.append({**msg, "content": "\n".join(c for c in text_chunks if c)})
        else:
            out.append(dict(msg))
    return out, stripped


def _extract_content_and_usage(body: dict[str, Any]) -> tuple[str, int, int]:
    choices = body.get("choices") or [{}]
    message = (choices[0] or {}).get("message") or {}
    raw_content = message.get("content") or ""
    if isinstance(raw_content, list):
        raw_content = "".join(
            str(part.get("text") or "") for part in raw_content if isinstance(part, dict)
        )
    usage = body.get("usage") or {}
    prompt_tokens = int(usage.get("prompt_tokens") or usage.get("input_tokens") or 0)
    completion_tokens = int(usage.get("completion_tokens") or usage.get("output_tokens") or 0)
    return str(raw_content), prompt_tokens, completion_tokens


def _post_chat_with_backoff(
    *,
    endpoint: str,
    headers: dict[str, str],
    payload: dict[str, Any],
    timeout: float,
    max_retries: int,
    http_post: Callable[..., Any],
    sleep_fn: Callable[[float], None],
) -> tuple[Optional[Any], Optional[str]]:
    last_err: Optional[str] = None
    for attempt in range(max_retries + 1):
        try:
            resp = http_post(endpoint, headers=headers, json=payload, timeout=timeout)
        except Exception as exc:
            last_err = f"network_error:{exc.__class__.__name__}"
            if attempt < max_retries:
                sleep_fn(min(4.0, (0.35 * (2**attempt)) + random.uniform(0.0, 0.15)))
                continue
            return None, last_err

        status = int(getattr(resp, "status_code", 0) or 0)
        if status in _RETRYABLE_STATUS_CODES and attempt < max_retries:
            last_err = f"http_{status}"
            sleep_fn(min(4.0, (0.4 * (2**attempt)) + random.uniform(0.0, 0.2)))
            continue
        return resp, (None if status == 200 else f"http_{status}")
    return None, last_err


def call_structured_json(
    schema_cls: type[T],
    *,
    system_prompt: str,
    user_content: str | list[dict[str, Any]],
    cfg: dict[str, Any],
    call_kind: str,
    prompt_version: str = "v1",
    temperature: float = 0.2,
    max_tokens: int = 1600,
    timeout: float = 35.0,
    max_retries: int = 2,
    max_repair_attempts: int = 1,
    ctx: Any = None,
    artifact_path: str = "",
    log_fn: Optional[Callable[[str], None]] = None,
    http_post: Optional[Callable[..., Any]] = None,
    sleep_fn: Callable[[float], None] = time.sleep,
) -> tuple[Optional[T], dict[str, Any]]:
    """Invoke an OpenAI-compatible chat endpoint and enforce Pydantic v2 structured output.

    Supports:
    - `response_format: json_schema` with automatic downgrade to `json_object` / prompt-only
    - Multimodal vision rejection automatic downgrade to text-only LLM
    - Exponential backoff retries on 429/5xx and transient network errors
    - Up to `max_repair_attempts` validation-error repair round-trip
    - Unified `llm_traces` record projection (auto-emits to `ctx.record_llm_trace` when provided)
    """
    log = log_fn or (lambda _m: None)
    post_fn = http_post or http_client.post
    base_url = str(cfg.get("base_url") or DEFAULT_BASE_URL).strip().rstrip("/")
    model = str(cfg.get("model") or DEFAULT_MODEL).strip()
    provider = infer_provider_name(base_url)
    trace_id = f"trc_{uuid.uuid4().hex[:12]}"

    t0 = time.perf_counter()
    total_prompt_tokens = 0
    total_completion_tokens = 0
    repair_attempts = 0
    fallback_mode = "none"
    error_code = ""
    response_format_mode = "json_object" if _prefers_json_object_mode(base_url) else "json_schema"
    has_vision_input = isinstance(user_content, list) and any(
        isinstance(p, dict) and p.get("type") == "image_url" for p in user_content
    )
    used_vision = has_vision_input

    def _finish(parsed_obj: Optional[T], *, schema_valid: bool) -> tuple[Optional[T], dict[str, Any]]:
        latency_ms = max(1, int(round((time.perf_counter() - t0) * 1000.0)))
        est_cost = estimate_cost_usd(
            model,
            total_prompt_tokens,
            total_completion_tokens,
            base_url=base_url,
        )
        meta_dict = {
            "prompt_version": prompt_version,
            "response_format_mode": response_format_mode,
            "used_vision": used_vision,
            "error_code": error_code,
        }
        trace_record: dict[str, Any] = {
            "trace_id": trace_id,
            "provider": provider,
            "model": model,
            "call_kind": call_kind,
            "prompt_tokens": total_prompt_tokens,
            "completion_tokens": total_completion_tokens,
            "estimated_cost_usd": est_cost,
            "latency_ms": latency_ms,
            "schema_valid": bool(schema_valid),
            "repair_attempts": repair_attempts,
            "fallback_mode": fallback_mode,
            "artifact_path": artifact_path,
            "meta": meta_dict,
            "meta_json": json.dumps(meta_dict, ensure_ascii=False),
        }
        if ctx is not None and hasattr(ctx, "record_llm_trace"):
            try:
                ctx.record_llm_trace(trace_record)
            except Exception as exc:
                log(f"[AI Runtime] record_llm_trace 失败: {exc}")
        return parsed_obj, trace_record

    if not is_runtime_configured(cfg):
        fallback_mode = "unconfigured"
        error_code = "not_configured"
        return _finish(None, schema_valid=False)

    endpoint = f"{base_url}/chat/completions"
    headers = {"Content-Type": "application/json"}
    api_key = str(cfg.get("api_key") or "").strip()
    if api_key:
        headers["Authorization"] = f"Bearer {api_key}"

    schema_json_hint = json.dumps(schema_cls.model_json_schema(), ensure_ascii=False)
    strict_schema = _build_openai_strict_schema(schema_cls)

    def _make_payload(messages: list[dict[str, Any]], fmt_mode: str) -> dict[str, Any]:
        req_msgs = [dict(m) for m in messages]
        if fmt_mode in ("json_object", "prompt_only") and req_msgs and req_msgs[0].get("role") == "system":
            if "JSON Schema" not in str(req_msgs[0].get("content") or ""):
                req_msgs[0]["content"] = (
                    f"{req_msgs[0]['content']}\n\n"
                    f"必须严格输出满足以下 JSON Schema 的单个 JSON 对象：\n{schema_json_hint}"
                )
        payload: dict[str, Any] = {
            "model": model,
            "messages": req_msgs,
            "temperature": temperature,
            "max_tokens": max_tokens,
        }
        if fmt_mode == "json_schema":
            payload["response_format"] = {
                "type": "json_schema",
                "json_schema": {
                    "name": schema_cls.__name__,
                    "strict": True,
                    "schema": strict_schema,
                },
            }
        elif fmt_mode == "json_object":
            payload["response_format"] = {"type": "json_object"}
        return payload

    messages: list[dict[str, Any]] = [
        {"role": "system", "content": system_prompt},
        {"role": "user", "content": user_content},
    ]

    def _invoke(msgs: list[dict[str, Any]]) -> tuple[Optional[str], Optional[str]]:
        nonlocal total_prompt_tokens, total_completion_tokens, response_format_mode
        nonlocal used_vision, fallback_mode

        cur_msgs = msgs
        payload = _make_payload(cur_msgs, response_format_mode)
        resp, err = _post_chat_with_backoff(
            endpoint=endpoint,
            headers=headers,
            payload=payload,
            timeout=timeout,
            max_retries=max_retries,
            http_post=post_fn,
            sleep_fn=sleep_fn,
        )
        if resp is None:
            return None, err or "request_failed"

        status = int(getattr(resp, "status_code", 0) or 0)
        # First check vision rejection on multimodal calls (e.g. text-only model returning 400/422)
        if used_vision and status in _VISION_REJECT_STATUS_CODES:
            text_msgs, stripped = _strip_vision_parts(cur_msgs)
            if stripped:
                used_vision = False
                fallback_mode = "text_only_llm"
                log(f"[AI Runtime] 模型 {model} 不支持视觉输入 (HTTP {status})，自动降级纯文本推理")
                cur_msgs = text_msgs
                resp, err = _post_chat_with_backoff(
                    endpoint=endpoint,
                    headers=headers,
                    payload=_make_payload(cur_msgs, response_format_mode),
                    timeout=timeout,
                    max_retries=max_retries,
                    http_post=post_fn,
                    sleep_fn=sleep_fn,
                )
                if resp is None:
                    return None, err or "request_failed"
                status = int(getattr(resp, "status_code", 0) or 0)

        # If json_schema rejected with 400/422, downgrade to json_object then prompt_only
        while status in (400, 422) and response_format_mode != "prompt_only":
            next_mode = "json_object" if response_format_mode == "json_schema" else "prompt_only"
            log(f"[AI Runtime] 端点拒绝 {response_format_mode} (HTTP {status})，降级为 {next_mode}")
            response_format_mode = next_mode
            resp, err = _post_chat_with_backoff(
                endpoint=endpoint,
                headers=headers,
                payload=_make_payload(cur_msgs, response_format_mode),
                timeout=timeout,
                max_retries=max_retries,
                http_post=post_fn,
                sleep_fn=sleep_fn,
            )
            if resp is None:
                return None, err or "request_failed"
            status = int(getattr(resp, "status_code", 0) or 0)

        if status != 200:
            return None, f"http_{status}"

        try:
            body = resp.json()
        except Exception as exc:
            return None, f"invalid_http_json:{exc.__class__.__name__}"

        text, p_tok, c_tok = _extract_content_and_usage(body)
        total_prompt_tokens += p_tok
        total_completion_tokens += c_tok
        return text, None

    raw_text, invoke_err = _invoke(messages)
    if invoke_err is not None or raw_text is None:
        error_code = invoke_err or "empty_response"
        if fallback_mode == "none":
            fallback_mode = "call_failed"
        return _finish(None, schema_valid=False)

    last_validation_err = ""
    for attempt in range(max_repair_attempts + 1):
        parsed_dict = extract_json_object(raw_text)
        if parsed_dict is not None:
            try:
                validated = schema_cls.model_validate(parsed_dict)
                return _finish(validated, schema_valid=True)
            except ValidationError as exc:
                last_validation_err = "; ".join(
                    f"{'.'.join(str(p) for p in e.get('loc', ()))}: {e.get('msg')}"
                    for e in exc.errors()[:6]
                )
        else:
            last_validation_err = "Output did not contain a valid JSON object"

        if attempt >= max_repair_attempts:
            error_code = "schema_validation_failed"
            if fallback_mode == "none":
                fallback_mode = "validation_failed"
            log(f"[AI Runtime] 结构化校验失败 ({call_kind}): {last_validation_err}")
            return _finish(None, schema_valid=False)

        repair_attempts += 1
        log(f"[AI Runtime] 触发第 {repair_attempts} 次 Schema 修复重试 ({call_kind}): {last_validation_err}")
        text_only_msgs, _ = _strip_vision_parts(messages)
        repair_msgs = [
            *text_only_msgs,
            {"role": "assistant", "content": raw_text[:2000]},
            {
                "role": "user",
                "content": (
                    "你上一次输出未通过严格 JSON Schema 校验。错误列表：\n"
                    f"{last_validation_err}\n\n"
                    "请仅修正上述错误并输出完整、合法的单个 JSON 对象，严禁包含任何解释文字。"
                ),
            },
        ]
        raw_text, invoke_err = _invoke(repair_msgs)
        if invoke_err is not None or raw_text is None:
            error_code = invoke_err or "repair_call_failed"
            if fallback_mode == "none":
                fallback_mode = "repair_failed"
            return _finish(None, schema_valid=False)

    error_code = "schema_validation_failed"
    return _finish(None, schema_valid=False)
