export function secDocumentMimeAllowed(contentType: string | null, filename: string): boolean {
  const normalized = contentType?.split(";", 1)[0]?.trim().toLowerCase();
  if (normalized && ["text/html", "text/plain", "application/xml", "text/xml"].includes(normalized)) return true;
  const textFilename = /\.(?:html?|txt|xml)$/i.test(filename);
  if (!normalized || normalized === "application/octet-stream") return textFilename;
  return false;
}
