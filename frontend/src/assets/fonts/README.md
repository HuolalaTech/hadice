# Hadice 自定义字体目录

当前等宽字体使用 `OpenMono-Regular.ttf`，在 [`frontend/src/styles/fonts.css`](../../styles/fonts.css) 中注册为 `'HadiceMono'`，并通过 `--font-mono` / `MONO_FONT_FAMILY` 统一作用于日志、抓包、终端、包名、序列号、JSON、数值等区域。

## 如何替换等宽字体

1. **同名替换（最简单）**：将新的 `.ttf` 字体文件直接覆盖为本目录下的 `OpenMono-Regular.ttf`。
2. **改名或使用 `.woff2`**：将新字体文件放到本目录，然后修改 `frontend/src/styles/fonts.css` 中的 `@font-face` `src: url('../assets/fonts/<你的字体文件>') format('<truetype|woff2|opentype>');` 即可。
