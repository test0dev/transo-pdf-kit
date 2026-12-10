# 沉浸式翻译的段落翻译、划词与 Transo 接入评估

调研日期为 2026 年 12 月 8 日。目标是让用户打开英文论文就能读一段、翻一段，遇到词或词组时在原处查义。评估对象包括官方扩展、普通 PDF 阅读器、PDF Pro、BabelDOC 和公开开发者接口。本地试验仅使用随原型提供的模拟论文。

## 直接接入的实测结论

**Web 版可以直接利用用户安装的沉浸式翻译。** 在临时 Chrome for Testing 配置中加载官方 GitHub 发行仓库的 Chrome 扩展（包内版本 1.36.1），访问本机原型的官方扩展模式。这个模式保留英文正文，关闭本地查词与预置译文按钮。扩展仅进入临时浏览器环境，项目没有收录第三方扩展包。[官方安装方式](https://immersivetranslate.com/docs/installation/) · [试验页](http://127.0.0.1:4187/?variant=D&provider=immersive)

| 实际操作 | 观测结果 |
| --- | --- |
| 在扩展设置中把「鼠标悬停」设为 Control 触发。指向示例第一页第一段并按键。 | 官方扩展在原文后插入中文，且未翻译第二段。使用扩展设置中选择的微软翻译。此结果验证 HTML 段落视图。 |
| 在逐段视图以及原版 PDF.js 文字层上分别选中 mean difference，再将鼠标移到扩展的小圆点。 | 两处均唤起官方划词卡，卡片收到准确词组。在原版 PDF 上重试单词 mean 时，测试账号状态为未登录，卡片要求登录并验证，未取得稳定的中文释义。 |
| 检查未安装扩展时的入口，并区分与固定示例的行为。 | 页面保留原文和官方安装链接。独立的本地示例才使用预置词义；它不能代表官方模型效果。 |

这次验证使用本地两页示例。逐段视图的段落边界由人工整理，原版视图由 PDF.js 渲染。尚待验证的分别是任意 PDF 的段落还原、用户登录后官方划词模型的结果，以及 Electron 内置集成。SDK 合作需要官方提供接入材料。

产品约定：后续分段翻译在每个对应的原文段落正下方展开译文，后续正文顺延，收起后恢复。当前交付优先做选词翻译。

## 读者的两个动作

| 用户动作 | 沉浸式翻译的处理 | 对 PDF 阅读器的意义 |
| --- | --- | --- |
| 读到难段落 | 启用悬停翻译后，在段上使用配置的触发键，网页在原段下显示译文，相同动作可以收起。官方快速开始与独立帮助页展示过不同的修饰键，应以用户设置为准。[操作示例](https://immersivetranslate.com/blog/sentence-translation-guide-zh-cn/) · [悬停设置](https://immersivetranslate.com/zh-Hans/docs/features/hover/) | 应允许用户跳过已读段落和代码。段尾换行、跨栏和公式不能被当成普通网页段落边界。 |
| 遇到生词或词组 | 划选准确范围，在选区旁以图标或圆点触发结果卡。可配置触发动作，支持词组、句子及朗读。与段落悬停有独立开关。[官方划词演示](https://immersivetranslate.com/zh-Hans/highlight/) · [操作指南](https://immersivetranslate.com/blog/sentence-translation-guide-zh-cn/) | 先让用户确认所查文本。选中 mean difference 时应处理整个短语；普通复制仍应可用。查词后继续读同一行，只有需要研究上下文时才进入对话。 |

官方曾针对长句卡片增加尺寸自适应、拖动调整和双语显示偏好；也曾修正复制快捷键引发悬停误触。原型验收应覆盖划词、拖动选择、复制、收起和重新选词的连续操作。[更新日志](https://immersivetranslate.com/zh-Hans/docs/CHANGELOG/)

## 哪部分可以直接用官方实现

| 接入途径 | 可以确定的能力 | 项目判断 |
| --- | --- | --- |
| 用户在浏览器安装官方扩展 | 在普通网页中由扩展提供划词和悬停翻译；可通过扩展设置选择语言、触发键及服务。官方高级配置支持按网站限定正文选择器。[安装说明](https://immersivetranslate.com/docs/installation/) · [网站规则](https://immersivetranslate.com/zh-Hans/docs/advanced/) | Web 版的最短验证路径。把论文正文呈现为有阅读顺序的 HTML 段落，把页码和原版位置留给 Transo；使用扩展时关闭原型自身的查词提示，避免双浮层。 |
| 官方嵌入式 JS SDK | 公开文档说明网站双语翻译、合作方标识、按钮挂载点和可翻译 DOM 范围。脚本地址需向官方获取。文档未承诺单独调用划词卡、悬停译段、PDF 页坐标或 Electron 支持。[SDK 文档](https://immersivetranslate.com/zh-Hans/docs/js-sdk/) | 若希望用户无需另装扩展，先向官方确认这两个交互和 Web、Desktop 两种宿主的支持范围。 |
| 产品预装或深度集成 | 官方招募平台合作，明确涵盖预装及深度集成；当前主扩展的仓库用于发行和反馈，旧开源项目已归档。[合作说明](https://immersivetranslate.com/zh-Hans/docs/browserExtensionIntegration/) · [官方仓库](https://github.com/immersive-translate/immersive-translate) | 有公开合作渠道。桌面宿主使用 Electron，扩展需按会话加载，Electron 仅实现部分 Chrome 扩展 API。浏览器试验只能证明该浏览器上的行为。[Electron 支持范围](https://www.electronjs.org/docs/latest/api/extensions/) |
| BabelDOC | 已用于本项目的全文翻译。其论文描述了段落识别、术语处理和保留布局的中间表示。[引擎论文](https://aclanthology.org/2026.acl-demo.25/) · [项目依赖](../../assets/runtime/translate.py) | 可以探索用它辅助建立段落与原页的关系。官方网页划词卡和扩展手势仍由另一组件提供。 |

若联系官方，邮件标题可用「浏览器插件集成合作」。一次确认四件事：SDK 能否启用两个独立动作；支持 HTML 段落与 PDF.js 文本层中的哪一种；是否支持 Electron 内随插件交付及其授权和计费方式；查词时发送选词、上下句还是更大范围的正文。官方指定联系邮箱为 support@immersivetranslate.com。[官方合作入口](https://immersivetranslate.com/zh-Hans/docs/browserExtensionIntegration/)

## 商业发行与独立实现

按 Transo 面向中国大陆客户提供收费 Web 和桌面阅读器、尚未取得单独商业协议的情形评估。浏览器试验验证了兼容性。公开 EULA 给用户的是个人、不可转让的使用许可，对商业目的使用、复制、分发及转售有明文限制。公开会员协议也将会员服务限定在个人非商业用途。若把扩展、脚本或个人会员能力包装为 Transo 收费权益，公开条款不足以支持这一交付。预装或嵌入 SDK 的可行路径是取得明确覆盖交付渠道、付费终端用户、计费与数据处理的书面商业授权。[扩展 EULA](https://immersivetranslate.com/en/docs/EULA/) · [会员服务协议第七节](https://immersivetranslate.com/zh-Hans/docs/MEMBERSHIP-TERMS/) · [集成合作](https://immersivetranslate.com/zh-Hans/docs/browserExtensionIntegration/)

用户自行安装扩展、Transo 仅提供标准可选文字和段落，涉及 Transo 分发第三方软件的风险较低。若产品主动驱动扩展、把翻译列为收费卖点、承诺官方支持或代客户调用服务，应按新的商业安排重新评估。服务条款还限制调用非公开接口。[EULA](https://immersivetranslate.com/en/docs/EULA/) · [服务条款](https://immersivetranslate.com/zh-Hans/docs/TERMS/)

建议按自有需求独立开发两个动作。用许可合适的 PDF 组件取得选区与段落，自己编写交互、样式、文案和服务端调用，使用有终端产品商用权的模型或词典，保留来源和开发记录。《计算机软件保护条例》第六条将思想、处理过程和操作方法排除在软件著作权保护之外，第二十四条涉及复制和发行软件等行为。这里的判断限于软件著作权及已查条款，未做专利检索或覆盖其他销售地区。[《计算机软件保护条例》](https://xzfg.moj.gov.cn/front/law/detail?LawID=581)

另有一项独立于沉浸式翻译的依赖问题。正式项目锁定的 BabelDOC 0.8.1 标注 AGPL-3.0，Python 适配器直接导入其模块。AGPL 允许商用；应结合实际修改、组合、分发及网络使用方式核对许可证、对应源码等义务。进程边界只是评估事实之一。新做的轻量查词和译段可以直接使用已获商用许可的模型服务，无需新增 BabelDOC 依赖。[版本锁定](../../assets/runtime/translate.py) · [适配器](../../src/babeldoc_runner.py) · [BabelDOC 0.8.1](https://pypi.org/project/BabelDOC/0.8.1/)

## 对照阅读背后的三种 PDF 处理方式

普通 PDF 阅读器适用于有文本层的文档。我在独立 Chrome 中打开了官网随附样本，看到文件入口、全文翻译下载、BabelDOC、样式设置和缩放控件。官方帮助说明可以仅翻译指定段落，调整错分段落和位置后重新翻译。选段粒度和纠错入口与本项目最相关。[在线阅读器](https://app.immersivetranslate.com/pdf/) · [普通 PDF 帮助](https://immersivetranslate.com/zh-Hans/docs/pdf-helper/)

PDF Pro 用 OCR 处理扫描件，可以重排多栏，每段原文后接译文。BabelDOC 侧重在翻译时保留原版结构，适合一边读正文一边对照原图。工具帮助列出图表区域、公式重叠、短段识别等限制。评估应使用一份双栏论文同时看这两种输出，分别检查顺读和原页核对。[官方学术阅读指南](https://immersivetranslate.com/blog/academic-literature-reading-translation-guide-zh-cn/) · [PDF Pro](https://immersivetranslate.com/zh-Hans/document/pdf-pro-translator/) · [BabelDOC 帮助](https://immersivetranslate.com/zh-Hans/document/help/?active-tab=babeldoc)

成本与传输范围跟入口有关。PDF Pro 有解析页数，会员模型另有 token 额度；BabelDOC 的快速开始与专门帮助分别涉及月解析页数、单次页数和模型 token。段落查询的成本应按实际服务单独评估。隐私政策另列 BabelDOC 上传文件可在服务所需期间暂存，履约后删除。该条针对上传文件，划词服务的数据范围需另核对。[文档帮助](https://immersivetranslate.com/zh-Hans/document/help/) · [快速开始](https://immersivetranslate.com/zh-Hans/docs/usage/) · [隐私政策](https://immersivetranslate.com/zh-Hans/docs/PRIVACY/)

## Transo 试验与验收

现有阅读器用 PDF.js 分别画页面和可选文字层，正式引用高亮作用于原文；原译文逐页对应。PDF.js 的文字片段按排版拆分，直接对片段插入译文可能遮住下一行或跨入邻栏。建议保留原版，提供由真实段落组成的阅读视图；建立段落索引时记录源文件版本、页码及原文框，以便回看图表。分段失败时允许直接划句查译。[现有阅读器](../../src/reader-view.jsx) · [项目说明](../../README.md)

原型提供两个可区分来源的入口。官方扩展试验页展示样本文段并把操作交给浏览器扩展，样本段落为人工整理。独立的本地交互示例使用固定双语段落和有限词条，演示每段独立展开、翻页返回、词组查义、中文术语对照和从 PDF 选区查看本段译文。两种入口均未接入正式插件。[官方扩展试验](http://127.0.0.1:4187/?variant=D&provider=immersive) · [本地交互示例](http://127.0.0.1:4187/?variant=D)

值得用三类输入验收：普通文本页上能单独翻第二段、复制并查 mean difference；双栏论文上选区跨行时不混入邻栏，能回到同页原图；扫描页有 OCR 文本框后才开放段落翻译。分别记录段落边界是否正确、弹层是否遮住原句、单段请求是否带入其他内容，以及关闭后阅读位置是否保持。尚未进行真实论文翻译质量或延迟基准测试。
