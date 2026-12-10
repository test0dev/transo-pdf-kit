---
name: pdf
description: Read and cite PDF pages, generate and visually review research reports, translate papers and deliver bilingual reading links.
---

## 阅读与引用

先用 pdf_info 查看页数、书签和首页复杂度。pdf_extract 的 pages 从 1 开始，每次最多 8 页，默认第 1 页。format=markdown 用于阅读，json 用于定位。query 在所选页逐个文本块中匹配。查询会统一全半角、大小写和连续空白。无匹配时，hasExtractedText 为 true 可换较短的同一行短语或检查相邻页；为 false 可用 pdf_render_pages 看原页，再决定是否使用 OCR。使用 ocr=true 时由 LiteParse 运行本地识别，首次使用可能需要联网获取语言数据。图、表、公式的依据写明页码。

## 生成 PDF

按用户要交付的内容，从 `templates/` 选择起稿文件。用户点名模板时优先使用指定模板。

| 交付场景 | 模板 | 重点 |
| --- | --- | --- |
| 快速读懂一篇论文 | `brief-summary.html` | 一页速览、主要结果、原文页码 |
| 围绕同一问题比较多篇论文 | `evidence-review.html` | 按研究逐行列出方法、结果、页码与可比性，再归纳分歧 |
| 汇报一批数据的分析结果 | `analysis-results.html` | 数据版本、方法、估计值、单位、不确定性与复现依据 |
| 开组会或写项目周报 | `research-update.html` | 待决事项、已完成工作、阻碍与下期行动 |
| 整理实验记录或方案 | `lab-protocol.html` | 材料、注意事项、编号步骤与对应观察、结果偏差和归档核对 |
| 撰写完整的多章节科研报告 | `academic-report.html` | 章节、图注、跨页表格与引用 |

1. 确定读者、结论、章节顺序和图表位置。在工作区以所选模板起草独立 HTML，设置文档标题，按材料增删行与章节，并替换所有 〔占位文字〕。来源未报告的值标为“未报告”，尚未确定的行动负责人或日期标为“待定”。内联 CSS 和图片数据，写好打印页边距和分页。
2. 调 pdf_build(sourcePath)，保留返回的 file 和预检告警。file 是会话临时文件。遇到 possible-horizontal-overflow 时，用 heading 和 caption（如有）定位源 HTML 中的章节与表格，再查看渲染页。遇到 image-unavailable 时，根据图片序号和 alt 定位缺图，把有权使用的原图嵌入 HTML 后重建。论文速览中的数值、单位和正负号需与原页截图核对。
3. 用 pdf_render_pages 对最终 PDF 分批看全页，每批最多 4 页。检查中文、公式、图注、对齐、跨页表格和末页。预检只能提示部分问题。
4. 按页修 HTML，重新 build。分页改变时复核从改动处到文末的页，最多修订三轮。达到上限时报告剩余问题。
5. 把已检查版本复制到用户工作区的输出目录，使用 present 交付。模型没有图像输入能力时说明视觉检查尚未完成。

## 翻译与双语阅读

用户请求整篇翻译时，调用 pdf_translate(path,targetLang,mode)。正文会由 BabelDOC 发给 Transo 模型。用宿主 jobs 工具跟踪 jobId。完成后把 mono 和 dual 成品复制到工作区再交付。双语阅读器使用原文和 mono 译文，保持相同页序。调用 pdf_reader，两个 path 均指向已保存的工作区 PDF；page、quote 可选。将返回的 .pdfpair 文件复制到工作区，以对应的页码和引文为链接文字并 present。打开时定位该原文页并高亮匹配的文本块。两份 PDF 内容变化后重建引用。

## 可选 Python 操作

先调 pdf_script_runtime()，用返回的 python 绝对路径执行本 Skill 的脚本。插件会自动准备解释器和依赖。scripts/extract_tables.py 导出指定页规则表格的 CSV；scripts/manipulate.py 合并或按页取子集并旋转、裁剪；scripts/forms.py 列出或填写 AcroForm。通过 --help 查参数。保留源文件。

多页科研报告用 academic-report.html。长表保留 thead 和列名，把不可拆分约束放在行上，让表格可以自然跨页。图与图注放在同一个 figure 内。渲染时检查续页的列名、页尾的图注与页码；修订增删正文后，重新核对跨页位置。
