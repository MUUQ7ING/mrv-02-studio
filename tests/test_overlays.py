import io

from PIL import Image

from backend import schema


def test_overlay_roundtrip_and_missing_asset_blocks_export(client, seeded_playlist):
    image = io.BytesIO()
    Image.new("RGBA", (24, 16), (0, 255, 0, 130)).save(image, "PNG")
    response = client.post("/api/overlay-assets", files={"file": ("overlay.png", image.getvalue(), "image/png")})
    assert response.status_code == 200, response.text
    asset = response.json()
    assert asset["kind"] == "image"
    path = asset["path"]
    assert client.get(f"/api/composition-media/{path}").content == image.getvalue()
    status_url = f"/api/overlay-assets/{path.rsplit('/', 1)[-1]}"
    assert client.get(status_url).json() == {"available": True}
    assert client.post(
        "/api/overlay-assets", files={"file": ("wrong.gif", image.getvalue(), "image/gif")}
    ).status_code == 400

    before = client.get("/api/playlist").json()
    before["outro"] = {"enabled": True, "text": "See you!", "duration": 5, "clear_tail": 2}
    song = before["songs"][0]
    song["clips"] = [{
        "start": song["start"], "end": song["end"],
        "overlays": [{**asset, "label": "overlay.png", "start": 0.5, "end": 2.5},
                     {"kind": "blur", "start": 0, "end": 2, "blur": 20}],
    }]
    before["songs"][1]["incoming_warning"] = {"text": "Next", "style": "center", "duration": 1}
    response = client.post("/api/playlist", json={"data": before})
    assert response.status_code == 200, response.text
    saved = schema.load_playlist(seeded_playlist / "playlist.json")
    assert saved.outro.text == "See you!"
    assert saved.songs[1].incoming_warning.style == "center"
    assert len(saved.songs[0].clips) == 1
    assert saved.songs[0].clips[0].overlays[0].path == path

    (seeded_playlist / path).unlink()
    assert client.get(status_url).json() == {"available": False}
    response = client.post("/api/remotion/render", json={})
    assert response.status_code == 400
    assert "Song A" in response.json()["detail"]
    assert "overlay.png" in response.json()["detail"]


def test_overlay_validation_rejects_out_of_order_interval_and_escape(client, seeded_playlist):
    playlist = client.get("/api/playlist").json()
    song = playlist["songs"][0]
    song["clips"] = [{"start": song["start"], "end": song["end"], "overlays": [
        {"kind": "image", "path": "overlays/../outside.png", "start": 2, "end": 1},
    ]}]
    response = client.post("/api/playlist", json={"data": playlist})
    assert response.status_code in (400, 422)
    reloaded = schema.load_playlist(seeded_playlist / "playlist.json")
    assert reloaded.songs[0].clips == []
