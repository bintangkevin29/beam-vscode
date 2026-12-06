// File icon theme scenario: `&scenario=icons`. Sends an icon theme with image icons (`.ts`, `.md`, folders) to the panel; the other files keep the default of the theme. `&mask=1` sends images that draw in the text color (`usesCurrentColor`). `&glyph=1` sends a glyph theme that uses a system font. `&none=1` sends no theme (the badges).
window.beamScenarios.push(() => {
  const params = new URLSearchParams(location.search);
  const svg = (body) => `data:image/svg+xml,${encodeURIComponent(`<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16">${body}</svg>`)}`;
  const mask = params.get("mask") === "1";
  const fill = (color) => (mask ? "#000" : color);
  const glyph = params.get("glyph") === "1";
  const icons = glyph
    ? { file: { char: "F", font: "preview", scale: 1, color: "#999" }, ts: { char: "T", font: "preview", scale: 1, color: "#519aba" }, md: { char: "M", font: "preview", scale: 1, color: "#e37933" }, folder: { char: "D", font: "preview", scale: 1, color: "#dcb67a" } }
    : {
        file: { uri: svg(`<path d="M3 1h6l4 4v10H3z" fill="${fill("#999")}"/>`) },
        ts: { uri: svg(`<rect x="1" y="1" width="14" height="14" rx="2" fill="${fill("#3178c6")}"/>`) },
        md: { uri: svg(`<rect x="1" y="3" width="14" height="10" rx="2" fill="${fill("#e37933")}"/>`) },
        folder: { uri: svg(`<path d="M1 3h5l1 2h8v8H1z" fill="${fill("#dcb67a")}"/>`) },
      };
  const theme = { fonts: [], icons, currentColor: mask, file: "file", folder: "folder", fileNames: {}, fileExtensions: { ts: "ts", tsx: "ts", md: "md" }, folderNames: {} };
  send({ type: "icon-theme", theme: params.get("none") === "1" ? null : theme });
});
