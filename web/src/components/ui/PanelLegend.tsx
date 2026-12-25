export function PanelLegend({ legend, suffix, printLegend = true }: {
  label: string;
  legend: string;
  suffix?: string;
  printLegend?: boolean;
}) {
  return (
    <span className="panel-legend" lang="en">
      {printLegend ? <span className="print-legend">{legend}</span> : <span>{legend}</span>}
      {suffix ? <span className="panel-legend-secondary mono">{suffix}</span> : null}
    </span>
  );
}
