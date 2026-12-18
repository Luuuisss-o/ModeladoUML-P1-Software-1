// Browser-only helpers for exported files.
const MAX_CANVAS_SIDE = 16000;

export function downloadBlob(blob, fileName) {
  const link = document.createElement("a");
  link.href = URL.createObjectURL(blob);
  link.download = fileName;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 0);
}

export const textBlob = (text, type) => new Blob([text], { type: `${type};charset=utf-8` });

// Rasterizes the standalone SVG (no external resources, so the canvas is never tainted).
export function svgToPngBlob(svg, width, height, scale = 2) {
  const ratio = Math.max(0.1, Math.min(scale, MAX_CANVAS_SIDE / width, MAX_CANVAS_SIDE / height));
  return new Promise((resolve, reject) => {
    const image = new Image(), url = URL.createObjectURL(new Blob([svg], { type: "image/svg+xml;charset=utf-8" }));
    image.onload = () => {
      const canvas = document.createElement("canvas");
      canvas.width = Math.round(width * ratio);
      canvas.height = Math.round(height * ratio);
      const context = canvas.getContext("2d");
      context.scale(ratio, ratio);
      context.drawImage(image, 0, 0, width, height);
      URL.revokeObjectURL(url);
      canvas.toBlob((blob) => (blob ? resolve(blob) : reject(Error("No se pudo generar la imagen PNG."))), "image/png");
    };
    image.onerror = () => { URL.revokeObjectURL(url); reject(Error("No se pudo dibujar el diagrama para la imagen PNG.")); };
    image.src = url;
  });
}
