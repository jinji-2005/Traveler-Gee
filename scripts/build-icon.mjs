// 用品牌 SVG 生成 1024×1024 的 PNG，交给 electron-builder 转 icns/ico。
// 单独生成一份是为了让构建机不必依赖系统图标工具。
import sharp from "sharp";
import { mkdir } from "node:fs/promises";

await mkdir("build", { recursive: true });
await sharp("public/brand/icon.svg", { density: 384 })
  .resize(1024, 1024, { fit: "contain", background: { r: 0, g: 0, b: 0, alpha: 0 } })
  .png()
  .toFile("build/icon.png");
console.log("已生成 build/icon.png");
