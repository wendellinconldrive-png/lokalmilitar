// Os ícones do app são versionados em base64 (public/icons-src/*.png.b64)
// e decodificados para public/*.png antes do build.
const fs = require("fs");
const path = require("path");
const publicDir = path.join(__dirname, "..", "public");
for (const name of ["icon-512", "icon-192", "apple-touch-icon", "icon-maskable-512"]) {
  const b64 = fs.readFileSync(path.join(publicDir, "icons-src", `${name}.png.b64`), "utf8");
  fs.writeFileSync(path.join(publicDir, `${name}.png`), Buffer.from(b64.replace(/\s/g, ""), "base64"));
  console.log(`ícone gerado: ${name}.png`);
}
