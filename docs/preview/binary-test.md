# 二进制 / 超大文件测试

这一页是**可点击的测试清单**。每个文件都标了「预期行为」，你点开对照即可。

判定规则（实现细节见 [tests/README.md](../../tests/README.md)）：

| 顺序 | 条件 | 结果 |
|---|---|---|
| 1 | 超过 `--max-preview`（默认 **20 MiB**）的 Markdown/源码/文本 | Markdown 直接显示**轻量源码页**；HTML 正常渲染、源码页轻量；源码/文本输出全文并关闭语法高亮、缩略图、页内搜索和行锚点；不再强制下载 |
| 2 | 命中源码/配置扩展名表 | **源码查看页**（行号 + 客户端高亮） |
| 3 | 命中内置 MIME 表 | 按表（图片/PDF…） |
| 4 | **无扩展名** | 看开头 **512 字节**有无 NUL：有→下载，无→按文本预览 |
| 5 | 其余 | `application/octet-stream` → 下载 |

> 可识别的压缩包优先进入虚拟包目录；包内条目再按上述大小/类型规则处理。

---

## 1. 无扩展名：512 字节嗅探边界

这一组是**核心测试**。`nul_at_511` 与 `nul_at_512` 只差一个字节的位置，结果应当**不同**。

| 文件 | 内容特征 | 预期 |
|---|---|---|
| [noext_text](binary/noext_text) | 纯中文文本，无 NUL | ✅ 预览 |
| [noext_empty](binary/noext_empty) | 0 字节 | ✅ 预览（空白页，不报错） |
| [noext_gbk](binary/noext_gbk) | GBK 编码，无 NUL | ✅ 预览（按检测编码解码，GBK 正常显示）|
| [noext_nul_at_0](binary/noext_nul_at_0) | NUL 在第 0 字节 | ⬇️ 下载 |
| [**noext_nul_at_511**](binary/noext_nul_at_511) | NUL 在第 511 字节（**512 内**）| ⬇️ **下载** |
| [**noext_nul_at_512**](binary/noext_nul_at_512) | NUL 在第 512 字节（**512 外**）| ⚠️ 服务端判**预览**，但 Chrome 自己也会下载 |
| [noext_nul_at_5000](binary/noext_nul_at_5000) | NUL 在第 5000 字节 | ✅ 预览（NUL 显示为不可见字符）|
| [noext_random](binary/noext_random) | 4096 字节随机数据 | ⬇️ 下载 |

> `nul_at_512` 这条是**两套阈值不同**的体现：我们的嗅探只看前 512 字节，Chrome 自己的检测范围更靠后一点。前 512 字节内出现 NUL 时两边一致判二进制，所以危险情形都被拦住了。

## 2. 有扩展名的真二进制格式

| 文件 | 真实格式 | 预期 |
|---|---|---|
| [real.png](binary/real.png) | 合法 PNG（纯标准库构造）| ✅ **内联显示图片** |
| [real.pdf](binary/real.pdf) | 合法最小 PDF | ✅ **内联显示**（浏览器 PDF 阅读器）|
| [real.zip](binary/real.zip) | 真 ZIP（含中文条目）| 📦 虚拟包目录（`/binary/real.zip/`）|
| [fake.elf](binary/fake.elf) | ELF 文件头 | ⬇️ 下载 |
| [fake.macho](binary/fake.macho) | Mach-O 文件头 | ⬇️ 下载 |

## 3. 超过 20 MiB 的文件（每种类型一个）

**这些是稀疏文件** —— 表观大小真的有 21-25 MiB，但磁盘与 git 只占几百 KB。所以你可以放心点。

| 文件 | 表观大小 | 预期 |
|---|---|---|
| [big.md](large/big.md) | 21 MiB | 📄 **直接显示轻量源码**（不渲染 Markdown，不再下载；关闭语法高亮、缩略图、页内搜索和行锚点）|
| [big.txt](large/big.txt) | 22 MiB | 📄 轻量源码页（输出全文，关闭高亮、缩略图、页内搜索和行锚点）|
| [big.bin](large/big.bin) | 23 MiB | 📥 `application/octet-stream`（按类型由浏览器下载，不再按大小强制 `attachment`）|
| [big.png](large/big.png) | 24 MiB | 🖼️ 仍内联返回（媒体不受限制；示例是稀疏文件，解码会失败）|
| [noext_big](large/noext_big) | 25 MiB | 📥 二进制 `application/octet-stream`（先按类型判定，不再被大小闸门拦成强制附件）|

### 关键对照：`?raw=1` 与显式下载

图片与音视频不受 `--max-preview` 限制；显式 `?download=1` 仍强制下载。

- [big.md](large/big.md) → 轻量源码页（不再下载）
- [big.md?raw=1](large/big.md?raw=1) → 轻量源码页
- [big.md?download=1](large/big.md?download=1) → 显式下载原文件

### 对照：正常大小仍然预览

- [code/sample.py](code/sample.py) → 预览
- [media/sample.gif](media/sample.gif) → 预览（动图）
- [index.md](index.md) → 本页

## 4. 自己造非稀疏的真实大文件

上面的稀疏文件内容是全零，适合测「超限」逻辑。如果你想测**真实内容**的大文件（比如 30 MiB 的中文文本，看它有多卡），用这个：

```bash
# 30 MiB 真实中文文本
python3 - <<'EOF'
line = "# 中文标题行：这一行大约 80 字节，用来模拟真实文本内容。\n"
with open("real-30mib.txt", "w", encoding="utf-8") as f:
    f.write(line * ((30*1024*1024) // len(line.encode())))
EOF
```

想看超大文本到底有多卡，把它放进服务根目录点开即可 —— 默认 20 MiB 是经验上限，
超过后不会下载，而是直接显示轻量源码（关闭高亮、缩略图、页内搜索和行锚点）。

## 5. 常用参数

```bash
# 关掉上限（任何大小都尝试预览）
mirador run docs --root docs --max-preview 0

# 收紧到 1 MiB（舒适阈值）
mirador run docs --root docs --max-preview 1M

# 放宽到 100 MiB
mirador run docs --root docs --max-preview 100M
```

---

## 6. 下载文件名的实测行为

点「⬇ 下载」时，服务端会给出 `filename` + `filename*`（RFC 6266/5987 双写）。
实测落盘结果：

| 文件 | 落盘文件名 | 说明 |
|---|---|---|
| `binary-test.md` | `binary-test.md` | ✅ 完全一致 |
| `large/big.md` | `big.md` | ✅ 完全一致 |
| `.gitignore` | `gitignore` | ⚠️ **前导点被去掉** |
| `config/.env` | `env` | ⚠️ 同上 |

### 关于点文件：这是浏览器的安全行为，服务端无法阻止

我穷举测过所有写法，**没有一种能让浏览器保留前导点**：

| Content-Disposition 写法 | 落盘 |
|---|---|
| 不写 filename（让浏览器从 URL 推导）| `gitignore.txt` ← **最差：点没了还多加 `.txt`** |
| `filename=".gitignore"` | `gitignore` |
| `filename=".gitignore"; filename*=UTF-8''.gitignore` | `gitignore` |
| `filename="%2Egitignore"` | `gitignore` |
| 只有 `filename*` | `gitignore` |
| `filename="dot.gitignore"` | `dot.gitignore` ✅ |

最后一行说明：**只要文件名不以点开头就能完整保留**。浏览器把以点开头的下载名
当成"隐藏文件"而拒绝，这是它的安全策略（防止下载出用户看不见的文件）。

所以现在的实现是**能做到的最好结果**：普通文件名完全一致；点文件丢掉前导点，
但**不会再多加 `.txt` 后缀**（不写 filename 时那个额外后缀才是真正的 bug）。

想拿到带点的原名，下载后自己改一下，或者从命令行取：

```bash
curl -O -J "http://127.0.0.1:8000/preview/.gitignore?download=1"
```

---

[返回预览总览](index.md) · [代码块专项测试](../guides/code-blocks.md)
