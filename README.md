# Bootanim Maker

旅行中的我，途经此地~

<img width="953" height="785" alt="image" src="https://github.com/user-attachments/assets/f34996e6-ee2d-4a00-9bc4-349a7023ed11" />


把 **GIF / 视频 / 一串图片** 做成安卓启动动画：直接产出 `bootanimation.zip`，或者一个能在
Magisk / KernelSU 里刷入的模块 zip。整个过程在本地 Windows 网页里完成——不用手机、不用 root、
不用装任何东西，双击 `index.html` 就能用。

## 特点

- **三种素材**：单个 GIF、单个视频、按 `00,01,02…` 命名的一串图片。
- **零依赖**：纯静态网页，浏览器内含解码、缩放、编码、打包全流程；没有任何 npm 依赖。
- **适配手机分辨率**：常用机型预设 + 自定义宽高，三种画面适配方式（原尺寸摆放 / 铺满裁切 / 完整显示）。
- **自动结构自检**：每次生成后重新解析自己产出的 zip，逐条校验 `STORE` 存储、`desc.txt` 逐字节、帧数一致。
- **纯浏览器处理**：不需要 Node、ffmpeg 或任何外部程序，离线可用。

## 快速开始

**在线用**：https://elaina-liv.github.io/bootanim-maker/ （GitHub Pages）

**离线用**：下载 [Releases](../../releases) 里的 zip，解压后双击 `index.html`。

流程：选素材 → 选分辨率 → 调参数 → 生成 → 下载。需要 Chrome / Edge 94+（GIF 依赖 `ImageDecoder`）。

生成后得到两个文件：

1. `bootanimation.zip` —— 直接替换手机上的同名文件，或用模块方式装；
2. `<模块名>_<版本>_<宽>x<高>_<fps>fps.zip` —— 可刷入的模块包。

> **隐私**：素材只在你自己的浏览器里解码处理，页面里没有任何上传或网络请求，断网也能用。

## 三种素材

**支持的格式**

| 素材类型 | 支持 | 不支持 |
|---|---|---|
| 单个文件 | GIF（动图）；MP4（H.264 / AV1）；WebM（VP8 / VP9 / AV1）；MKV 视内部编码而定 | MP4（H.265 / HEVC）、MOV、Ogg / Theora |
| 图片序列 | PNG、JPG / JPEG、WebP、BMP、AVIF、GIF（动图只取首帧） | — |

能力边界由浏览器决定（页面用 `canPlayType` 与 `ImageDecoder` 判定的结果如上）。
遇到不支持的编码，先用外部工具转成 H.264 MP4，或直接切成 PNG 序列。

**① 单个 GIF / 视频** —— 按 FPS 从素材里均匀取帧，帧数 = 时长 × FPS。

**② 图片序列** —— 把「素材类型」切到「图片序列」，然后多选图片，或点「选整个文件夹」。

- 命名规则：按 `00`、`01`、`02`… 递增，两位补零；超过 99 张改三位 `000`、`001`…；支持 PNG / JPG / WebP。
- **不需要**自己改名成 `frame_00001.png`：页面按文件名做**自然排序**（`1/2/10` 会排成 `1/2/10` 而不是 `1/10/2`），
  再统一重排成 `frame_00001.png…`。选中顺序、拖入顺序都不影响结果。
- 页面会显示「共 N 张 · 顺序：首张 → 末张」，数字位数不一致时明确警告，方便核对。
- 一张图 = 一帧，**张数就是帧数**，FPS 只决定播放速度（10 张 @ 10fps = 1 秒）。
- 序列模式下每张图只取一帧，动图请切回「单个 GIF / 视频」。

**③ 画面适配**（对三种素材都生效）

- **原尺寸显示（默认）**：按素材原始像素贴到屏幕上，位置和大小自己摆。
- 铺满裁切：填满屏幕，边缘会被裁掉。
- 完整显示：整幅内容都在，多余部分补黑边。

**原尺寸显示的摆放编辑器**（选「原尺寸显示」后出现在参数区）：

- 左边是画布（最高 560px），显示素材首帧（图片序列取第一张、GIF 取首帧、视频定位到 0 秒），默认按 100% 原始尺寸居中。
- **拖动画面**即可移动位置，**拖右下角的蓝色方块**即可缩放。
- 右边是数值框，也可以直接填：**缩放 %**、**宽**、**高**、**X**、**Y**。画布与输入框双向联动——
  拖完会回填数字，填完数字画面立刻更新。
- **锁定宽高比**（默认开）：改宽自动算高、改高自动算宽，拉拽时严格保持原始比例；关掉后可自由拉伸成任意宽高。
- 「重置居中」一键回到 100% 原始尺寸并居中。
- 画布上方实时显示：`画布 1440×3200　原始 400×600　缩放 75%　绘制 300×450　位置 (110, 240)　已锁定宽高比`。
  开头那个**目标画布尺寸**是给你核对用的：换分辨率后先看这里，确认编辑器与产出用的是同一张画布。
- 超出屏幕的部分会被自然裁掉——这正是「按原尺寸摆放」的预期行为。

## desc.txt 参数

`desc.txt` 是启动动画的说明书。页面「3. desc.txt 参数」一栏可以逐项调整，右边实时显示即将写进文件的原文。

**第一行：`宽 高 FPS`**

- 宽高来自上方分辨率设置；FPS 决定播放速度。这两个值必须与实际帧图片尺寸一致，否则画面会被拉伸。
- 可选在第 4 个位置追加 `1`，启用系统进度显示（Android 12+；老系统会忽略这个多余的数）。

**播放段行：`类型 遍数 停顿 目录`**

| 字段 | 含义 | 说明 |
|---|---|---|
| 类型 | `p` / `c` | `p`：收到「启动已完成」信号就结束该段；`c`：忽略这个信号，强制播完 |
| 遍数 count | 该段循环多少遍 | **0 表示无限循环**；配合 `p` 就是「一直播到开机完成」 |
| 停顿 pause | 每遍之间停顿多少**帧** | 源码按 `pause × 单帧时长` 计算，实际秒数约 `pause ÷ FPS`；0 = 不停顿 |
| 目录 path | 帧图片所在目录 | 本工具固定为 `part0` |

常用组合：

```text
1080 2400 10
p 0 0 part0      ← 默认：循环播放，直到系统启动完成
c 1 0 part0      ← 强制完整播 1 遍，即使系统已就绪也不中断（会延长开机时间）
p 1 0 part0      ← 只播 1 遍然后停在最后一帧
p 3 0 part0      ← 播 3 遍
p 0 10 part0     ← 无限循环，每遍之间停 10 帧（10fps 下约 1 秒）
```

注意：`c` 与 `0` 同时出现意味着「无限循环且不响应启动完成」，页面会给出警告——开机画面可能停留很久。
不同厂商对 `pause` 的解释可能不同，建议刷入后按观感微调。

## 模块挂载位置

模块 zip 里的 `bootanimation.zip` 会按所选「模块挂载路径」放进对应目录，安装后由 Magisk
以 systemless（magic mount）方式叠加到真实系统路径上——**不改真实分区、不动 boot.img**，
卸载模块即恢复原动画。

| 下拉选项 | 模块 zip 内路径 | 手机上的生效路径 | 常见机型 |
|---|---|---|---|
| product（默认） | `system/product/media/bootanimation.zip` | `/system/product/media/`（多数机型等同 `/product/media/`） | 多数现代机型 |
| system | `system/media/bootanimation.zip` | `/system/media/` | 原生 AOSP 风格、部分老机型 |
| my_product | `my_product/media/bootanimation.zip` | `/my_product/media/` | 一加 / OPPO 系 |
| system_ext | `system_ext/media/bootanimation.zip` | `/system_ext/media/` | 少量机型 |
| oem | `oem/media/bootanimation.zip` | `/oem/media/` | 部分厂商 |
| **all（全覆盖）** | 上面 5 条路径**各放一份** | 5 处同时生效 | **不知道选哪个就选这个**；模块体积约为单路径的 5 倍 |
| **custom（自行输入）** | 你填的路径去掉开头 `/` | 你填的那条路径 | 明确知道自己机器路径的用户 |

**先查再选**——用 adb 看哪个文件真实存在，那个才是生效路径：

```bash
adb shell ls -l /system/media/bootanimation.zip /product/media/bootanimation.zip \
  /my_product/media/bootanimation.zip /system_ext/media/bootanimation.zip /oem/media/bootanimation.zip
```

放错位置不会损坏系统，只是动画不生效。页面生成结果里也会显示「模块覆盖路径」，方便核对。

「all / 全覆盖」是把同一份 `bootanimation.zip` 复制进 5 个候选路径，好处是不用查手机就知道一定能命中，
代价是模块 zip 体积约为单路径的 5 倍（PNG 帧尤其明显，1080×2400 长动画可能几百 MB）。
知道你机器确切路径时选单项更省空间。

「custom / 自行输入」只需填手机上的 **bootanimation.zip 完整路径**，例如
`/my_product/media/bootanimation.zip`；模块会把它放到「去掉开头 `/`」的同名位置
（`my_product/media/bootanimation.zip`），因为 Magisk 就是把模块根目录映射到 `/`。
页面会实时回显换算后的模块内路径。校验规则：必须以 `bootanimation.zip` 结尾（以 `/` 结尾会自动补全）、
不能含 `..` 与空格、至少两级目录。

## 模块信息（module.prop）

页面「4. 模块信息」可以直接改模块 zip 里那份 `module.prop`，右边实时预览最终内容：

| 字段 | 作用 | 规则 |
|---|---|---|
| `id` | 模块 ID（相当于包名），决定手机上的安装目录 `/data/adb/modules/<id>` | 小写字母开头，只含小写字母/数字/`.` `_` `-`，最长 64 位 |
| `name` | Magisk / KernelSU 里显示的模块名 | 不能为空 |
| `version` | 显示用版本号（如 `v2.3`） | 不能为空 |
| `versionCode` | 整数，管理器用它判断"谁更新" | 1 – 2147483647 |
| `author` | 作者 | 可留空 |
| `description` | 描述 | 留空则自动写入「由 Bootanim Maker Web 生成：N 帧 宽x高 FPSfps 启动动画，覆盖 …」 |

注意两点：

- **改 `id` 等于换一个模块**：手机会装到 `/data/adb/modules/<新 id>`，旧 id 的目录不会自动删除，需要自己卸掉。
- 各字段都不能换行（`module.prop` 是按行解析的），描述里的换行会被自动压成空格。

## 产物

- `bootanimation.zip`：`desc.txt` + `part0/frame_00001.png…`，全部以 STORE 方式存储，
  可直接替换 `/system/product/media/bootanimation.zip`（或模块目录下的同名路径）。
- 模块 zip，文件名按 `<模块名称>_<版本号>_<宽>x<高>_<fps>fps.zip` 自动生成（例如
  `Bootanim Maker_v1.0_1080x2400_10fps.zip`；名称里不能进文件名的字符会被替换成 `_`）：
  内含 `module.prop`、`META-INF` 安装脚本和 `system/product/media/bootanimation.zip`。
  手机上「Magisk → 模块 → 从本地安装」刷入后重启生效。

## 目录结构

```text
bootanim-maker/
├── index.html                 入口页（双击打开）
├── app.js                     界面与流程编排、自检、下载
├── frames.js                  GIF / 视频 / 图片序列 取帧与缩放
├── zip.js                     STORE 方式 zip 写入与解析
├── module-template.js         内嵌的模块安装脚本（生成物，请勿手改）
├── README.md
└── .nojekyll                  GitHub Pages 用（跳过 Jekyll）
```

开发用的模板源文件、打包工具与回归测试放在本地 `dev/` 目录（`.gitignore` 已排除，不随仓库发布）。

## 自检

```powershell
node dev/test/node-check.js    # zip 结构 / STORE / desc.txt 逐字节 / 模块 zip
```

浏览器里还有不用选文件的整链路自检（`?` 后面接参数）：

```text
index.html?selftest=synthetic              合成动画跑完整管线（不需要任何素材）
index.html?selftest=inline                 内存里生成 4 张测试图，验证摆放坐标与像素结果
index.html?selftest=inline&res=1440x3200&fit=native&tf=200,400,300,450
                                           指定分辨率 + 摆放坐标，并打印读回帧的采样像素
index.html?selftest=synthetic&part=c&count=2&pause=5&progress=1   验证 desc.txt 参数
index.html?selftest=synthetic&mount=all                          验证全覆盖模块结构（5 份副本）
index.html?selftest=synthetic&mount=custom&path=/oem/media/bootanimation.zip   验证自行输入路径
index.html?selftest=synthetic&modid=my.anim&modname=测试&modver=v2&modcode=2   验证 module.prop 自定义

其余素材（GIF / 视频 / 图片序列）需要你手动选择，无法自动化。

## 实现说明

**为什么不需要 ffmpeg**：`bootanimation.zip` 要的就是「一堆图片 + 一行描述文件」，而浏览器本身
就是完整的图片/视频解码器——GIF 走 `ImageDecoder`，视频走 `<video>` 逐帧 seek 后画到 canvas，
图片序列走 `createImageBitmap`；缩放裁剪在 canvas 上一次完成，再用自带的 STORE zip 写入器打包。

**两条不能碰的硬约束**：

- `desc.txt` 内容为 `宽 高 FPS\r\np 0 0 part0\r\n`；
- zip 内所有条目必须 **STORE 不压缩**存储，否则开机动画不播放。

**模块 zip 为什么能刷**：`META-INF/com/google/android/update-binary` 是 Magisk 官方现行的
`module_installer.sh`（逐字拷贝，612 字节），透过它加载系统的 `util_functions.sh` 走标准安装流程；
`updater-script` 内容为 `#MAGISK`。模块 id 默认 `bootanimmaker`，可在页面「4. 模块信息」里改。

## 限制

- 帧数 = 时长 × FPS（图片序列则等于张数），上限 1200 帧；分辨率越大、时长越长，产物越大。
- 1080×2400 的 PNG 一帧约几百 KB，长素材很容易上百 MB；可用 JPEG 帧把体积压下来（兼容性略差）。
- 建议 10–15 FPS，超过 17 FPS 安卓开机时容易卡顿或冻结。
- 分辨率必须手填或选预设：网页读不到手机屏幕，这是唯一无法自动的一环。
- 模块 zip 未在真机刷入验证；结构、安装脚本、权限位均已按官方模板对齐，刷机风险请自担。
- 取帧依赖浏览器能力：GIF 需要 `ImageDecoder`（Chrome / Edge 94+）；视频只支持浏览器能解的编码——
  H.264 / AV1 可以，H.265 / HEVC 通常不能（详见上面「支持的格式」）。
- 建议用较新的 Chrome / Edge；老浏览器或缺 `ImageDecoder` 的引擎读不了 GIF。
