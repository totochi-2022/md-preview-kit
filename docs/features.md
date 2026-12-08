# 自分で作った md の機能一覧

md-preview-kit（図を描く部品）と、claude-desk の右の窓（/view）・直す画面の分。2026-12-08 時点。

```mermaid
flowchart LR
  md[md ファイル] --> view["右の窓 /view<br>描く・見張る"]
  aiseki["相席のエディタ<br>打ちかけ・カーソル"] -- /op/viv --> view
  view -- フェンスの ✏ --> fence["/fence<br>図＋ソース"]
  view -- 図の ✏ --> fig["/figedit<br>.fig.svg・.drawio.svg"]
  fence -- そのフェンスだけ書き換え --> md
  kit["md-preview-kit<br>wavedrom・chart・kvlist"] --> view
  kit --> vscode[VS Code 拡張]
  kit --> pdf[md2pdf → PDF]
```

## 1. 描けるもの（md-preview-kit ＋ /view）

書式の正本は ~/work/md-preview-kit/sample.md（§ は節の番号）。

| 描くもの | 書き方 | 作り | sample.md |
|---|---|---|---|
| タイミング図 | ` ```wavedrom ` | 自作の部品（WaveDrom を使う） | §16 |
| グラフ（棒・折れ線・円…） | ` ```chart `（Chart.js の設定を JSON5） | 自作の部品（Chart.js を使う） | §12 |
| ラダー図（KV ニーモニック） | ` ```kvlist ` | 自作（ladder_viewer から作る。同じデバイスをホバーで光らせる） | §14 |
| 回路図 | `![](図.fig.svg)` | 自作（schemdraw のソースを埋め込んだ SVG） | §15 |
| 作図ツールの図 | `![](図.drawio.svg)` | draw.io（ただの SVG） | §13 |
| フローチャート・シーケンス図 | ` ```mermaid ` | mermaid（/view では描く。VS Code は本体の機能） | §11 |
| 数式 | `$…$`・`$$…$$` | KaTeX | §9 |
| 壊れたフェンス | — | その場に赤いエラー。ページは壊れない | §18 |

- フェンスの中は **JSON5 のデータとして読むだけ**。eval しないので、人に配った md を開かせても安全。
- 図の描画はブラウザの中だけ。サーバー・変換コマンドは要らない（オフラインでも動く）。
- 図の無い環境で開いても、図の所が文字で見えるだけで、普通の md として読める。

### 見本（右上の ✏ から直す画面に入れる）

**タイミング図**（` ```wavedrom `）

```wavedrom
{ signal: [
  { name: "clk",  wave: "p......." },
  { name: "req",  wave: "0.1..0.." },
  { name: "ack",  wave: "0..1..0." },
  { name: "data", wave: "x.=.=.x.", data: ["D0", "D1"] }
],
  head: { text: "handshake" }
}
```

**グラフ**（` ```chart `）

```chart
{ type: "bar",
  data: {
    labels: ["Mon","Tue","Wed","Thu","Fri"],
    datasets: [{ label: "処理数", data: [12, 19, 7, 15, 9] }]
  },
  options: { plugins: { title: { display: true, text: "週次処理数" } } }
}
```

```chart
{ type: "doughnut",
  data: { labels: ["OK","再検査","NG"], datasets: [{ data: [82, 12, 6] }] },
  options: { plugins: { legend: { position: "right" } } }
}
```

**ラダー図**（` ```kvlist `。同じデバイスにマウスを乗せると全部光る）

```kvlist
DEVICE:53
;MODULE:bbbb
;MODULE_TYPE:0
;SCRIPT_TYPE:
LD MR3013
OUT MR2013
LD MR3013
AND MR3014
SET MR1000
NCJ #1000
LD CR2002
OUT MR3012
LABEL #1000
LD MR3014
@SMOV "H:1" DM8000
END
ENDH
```

**回路図**（`![](../sample.fig.svg)`。schemdraw のソース入り）

![](../sample.fig.svg)

**作図ツールの図**（`![](../sample.drawio.svg)`）

![](../sample.drawio.svg)

**シーケンス図**（` ```mermaid `）

```mermaid
sequenceDiagram
    participant U as 作業者
    participant E as エディタ
    participant P as 右の窓
    U->>E: md を保存
    E->>P: 書き換わった
    P->>P: フェンスを図に描く
    P-->>U: 図が新しくなる
```

**数式**: ローパスのカットオフ周波数は $f_c = 1/(2\pi R C)$。

$$
V_{out}(s) = \frac{1}{1 + sRC} \, V_{in}(s)
$$

**チェックリスト**

- [x] 見本を入れる
- [ ] 置き場所を決める

**壊れたフェンス**（赤いエラーが出れば正しい動き）

```wavedrom
{ signal: [ { name: "broken", wave: }
```

## 2. 右の窓（/view）

| 機能 | 中身 |
|---|---|
| 描き直し | 保存すると 1 秒ほどで描き直す。md が指している画像が書き換わっても描き直す |
| 相席と連動 | 相席のエディタの**保存前の打ちかけ**を描き、**カーソルの行**へ表示を送る（Vivify をやめて自前に。2026-12-07） |
| リンク | 相対の画像は /file、ほかの md は /view へ。:40 のような行番号付きもその行へ |
| どこからでも | スマホ・ほかの PC のブラウザでも同じ表示（家の下のファイル。この PC からは /mnt も） |
| md 以外 | コード・テキストは色分け（Pygments）・行番号・:行 へ飛ぶ・折り返しの切り替え |
| 閉じ込め | md の中の HTML は、閉じ込めた枠（/view/inner）の中だけで出す |

## 3. 直す画面

| 入口 | 画面 | 中身 |
|---|---|---|
| 図のフェンスの右上の ✏ | /fence | 上に図・下にそのフェンスのソース。打つと描き直し、保存で**そのフェンスだけ**書き換える（外で書き換わっていたら書かない） |
| .fig.svg の ✏ | /figedit | schemdraw の Python を直すと図を作り直して埋め込む（失敗したら図は古いまま） |
| .drawio.svg の ✏ | /figedit | draw.io で直す |
| 📝 エディタ | /editor | CodeMirror 5。打つと少しして自動で保存、外からの書き換えは混ぜる（diff-match-patch） |
| 相席 | nvim | 打ちかけ・カーソルを /op/viv で /view に送る |

## 4. md-preview-kit のほかの使い道

| 使い道 | 中身 |
|---|---|
| VS Code の拡張 | adapters/vscode。VS Code の md プレビューで同じ図を描く |
| PDF にする | node tools/md2pdf.mjs <file.md> [-o out.pdf] [--page-numbers]（headless Chrome。配布用の紙面） |
| claude-desk | adapters/claude-desk（/view が kit のスクリプトを読む） |
| Vivify | adapters/vivify（もう使っていない。2026-12-07 に外した） |

## 5. Claude に書かせる時

- 「md にまとめて」「グラフにして」等で、書き方の表が rule-deliver から届く（docs/when/desk-md.md）。
- 使う図の節だけ sample.md を読んで書き、`claude-desk show` で右の窓に出す。
