import { useCallback, useState } from "react";
import { diagramToSvg } from "./diagram-svg.js";
import { exportFileName, toMermaid, toPlantUml } from "./diagram-text.js";
import { downloadBlob, svgToPngBlob, textBlob } from "./download.js";

export const EXPORT_FORMATS = [
  { id: "png", label: "Imagen PNG" },
  { id: "svg", label: "Imagen SVG" },
  { id: "plantuml", label: "PlantUML (.puml)" },
  { id: "mermaid", label: "Mermaid (.mmd)" },
];

// Client-side exports of the diagram currently on screen. Nothing is sent to the server.
export function useDiagramExport({ diagram, classDimensions, setError }) {
  const [busy, setBusy] = useState(false);
  const exportAs = useCallback(async (format) => {
    if (!diagram) return;
    setBusy(true);
    setError("");
    try {
      const title = diagram.title;
      if (format === "plantuml") downloadBlob(textBlob(toPlantUml(diagram), "text/plain"), exportFileName(title, "puml"));
      else if (format === "mermaid") downloadBlob(textBlob(toMermaid(diagram), "text/plain"), exportFileName(title, "mmd"));
      else {
        const { svg, width, height } = diagramToSvg(diagram, classDimensions);
        if (format === "svg") downloadBlob(textBlob(svg, "image/svg+xml"), exportFileName(title, "svg"));
        else downloadBlob(await svgToPngBlob(svg, width, height), exportFileName(title, "png"));
      }
    } catch (error) {
      setError(error.message || "No se pudo exportar el diagrama.");
    } finally {
      setBusy(false);
    }
  }, [diagram, classDimensions, setError]);
  return { busy, exportAs };
}
