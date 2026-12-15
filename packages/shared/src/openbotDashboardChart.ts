import { CHART_VIEW_DOCUMENT } from "@t3tools/openbot-vendor/chart-view";

export function dashboardChart(
  source: string,
  title: string,
  height: number,
  locale: string,
  dark: boolean,
) {
  // Never interpolate chart content into executable markup. The OpenBot viewer mounts after its embedded font loads.
  const data = JSON.stringify({
    source,
    title,
    height,
    narrow: false,
    scroll: false,
    locale,
    formatLocale: locale,
    scheme: dark ? "dark" : "light",
  }).replaceAll("<", "\\u003c");
  const init = `<script>window.addEventListener("load",async()=>{await Promise.allSettled(Array.from(document.fonts,f=>f.loaded));window.openbotChartView.show(${data})})</script>`;
  return CHART_VIEW_DOCUMENT.replace("</body>", () => init + "</body>");
}
