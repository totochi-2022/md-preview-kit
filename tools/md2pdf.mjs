#!/usr/bin/env node
// md2pdf — md を「プレビューで見えているまま」配布用 PDF にする。
//
// なぜブラウザの印刷ではないか:
//   印刷ダイアログ経由だとヘッダ(日付・URL)とフッタが既定で付き、余白も選べない。
//   CDP の Page.printToPDF を直接叩けば全部こちらで決められる。
//
// なぜ wkhtmltopdf ではないか:
//   この md の図(wavedrom / chart / kvlist / mermaid)は**クライアント側 JS**が描く。
//   wkhtmltopdf の Qt WebKit では動かず、図が落ちる。プレビューと同じ Chrome で
//   撮るのが唯一「見たまま」になる方法。
//
// なぜ HTML を組み直さないか:
//   md-preview-kit を作った動機が「レンダリング経路のコピーを持つと drift する」。
//   すでに描けている Vivify のページを開いて、印刷用 CSS を被せて撮るだけにする。
//
// 依存ゼロ: Node 20+ の組み込み WebSocket で CDP を直接話す（puppeteer 不要）。
//
// 使い方:
//   node tools/md2pdf.mjs <file.md> [-o out.pdf] [--page-numbers]
//                         [--paper A4|A3|Letter] [--margin 15mm] [--landscape]
//                         [--port 31622] [--timeout 30]

import { spawn, execFileSync } from 'node:child_process';
import { mkdtempSync, rmSync, writeFileSync, readFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve, basename } from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = fileURLToPath(new URL('.', import.meta.url));
const PRINT_CSS = join(HERE, '..', 'scripts', 'print.css');

// ── 引数 ───────────────────────────────────────────────────────────────
const PAPER = { // インチ。printToPDF は inch で受ける
    a4: [8.27, 11.69], a3: [11.69, 16.54], letter: [8.5, 11], legal: [8.5, 14],
};

function usage(msg) {
    if (msg) console.error('md2pdf: ' + msg);
    console.error(`使い方: node md2pdf.mjs <file.md> [options]

  -o, --out <path>     出力先 (既定: <file>.pdf)
      --page-numbers   ページ番号をフッタに入れる (既定: 入れない)
      --paper <name>   A4 / A3 / Letter / Legal (既定: A4)
      --margin <len>   余白 15mm / 0.6in のように (既定: 15mm)
      --landscape      横置き
      --port <n>       Vivify のポート (既定: 31622)
      --timeout <sec>  図の描画待ちの上限 (既定: 30)
      --keep           一時プロファイルを消さない (調査用)`);
    process.exit(msg ? 2 : 0);
}

const argv = process.argv.slice(2);
const opt = {
    out: null, pageNumbers: false, paper: 'a4', margin: '15mm',
    landscape: false, port: 31622, timeout: 30, keep: false, file: null,
};
for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    const next = () => { const v = argv[++i]; if (v === undefined) usage(`${a} に値が要る`); return v; };
    if (a === '-h' || a === '--help') usage();
    else if (a === '-o' || a === '--out') opt.out = next();
    else if (a === '--page-numbers') opt.pageNumbers = true;
    else if (a === '--paper') opt.paper = next().toLowerCase();
    else if (a === '--margin') opt.margin = next();
    else if (a === '--landscape') opt.landscape = true;
    else if (a === '--port') opt.port = Number(next());
    else if (a === '--timeout') opt.timeout = Number(next());
    else if (a === '--keep') opt.keep = true;
    else if (a.startsWith('-')) usage(`知らないオプション: ${a}`);
    else if (!opt.file) opt.file = a;
    else usage('入力ファイルは1つだけ');
}
if (!opt.file) usage('入力の md を指定してください');
if (!PAPER[opt.paper]) usage(`用紙は ${Object.keys(PAPER).join(' / ')} のいずれか`);

const src = resolve(opt.file);
if (!existsSync(src)) usage(`ファイルが無い: ${src}`);
const out = resolve(opt.out || src.replace(/\.(md|markdown)$/i, '') + '.pdf');

// 長さ(15mm / 0.6in / 12pt)をインチに直す。printToPDF が inch しか受けないため。
function toInch(len) {
    const m = String(len).trim().match(/^([\d.]+)\s*(mm|cm|in|pt|px)?$/);
    if (!m) usage(`余白の書式が不正: ${len}`);
    const v = parseFloat(m[1]);
    switch (m[2] || 'mm') {
        case 'mm': return v / 25.4;
        case 'cm': return v / 2.54;
        case 'in': return v;
        case 'pt': return v / 72;
        case 'px': return v / 96;
    }
}

// ── Vivify が上がっているか ─────────────────────────────────────────────
async function ensureVivify(port) {
    const alive = async () => {
        try {
            // WSL mirrored では未使用ポートへの接続がハングするので必ず timeout を付ける
            const r = await fetch(`http://localhost:${port}/health`,
                { signal: AbortSignal.timeout(800) });
            return r.ok;
        } catch { return false; }
    };
    if (await alive()) return;
    console.error('vivify-server を起動します…');
    spawn('vivify-server', [], { detach: true, stdio: 'ignore' }).unref();
    for (let i = 0; i < 40; i++) {
        await new Promise((r) => setTimeout(r, 250));
        if (await alive()) return;
    }
    throw new Error(`vivify-server に繋がりません (localhost:${port})。`
        + ' vivify/install.sh を実行済みか確認してください');
}

// ── CDP（依存ゼロ・組み込み WebSocket）──────────────────────────────────
class CDP {
    constructor(ws) { this.ws = ws; this.id = 0; this.waiting = new Map(); this.handlers = new Map(); }

    static async attach(wsUrl) {
        const ws = new WebSocket(wsUrl);
        await new Promise((ok, ng) => {
            ws.addEventListener('open', ok, { once: true });
            ws.addEventListener('error', () => ng(new Error('CDP に接続できません')), { once: true });
        });
        const c = new CDP(ws);
        ws.addEventListener('message', (ev) => {
            const msg = JSON.parse(ev.data);
            if (msg.id && c.waiting.has(msg.id)) {
                const { ok, ng } = c.waiting.get(msg.id);
                c.waiting.delete(msg.id);
                msg.error ? ng(new Error(msg.error.message)) : ok(msg.result);
            } else if (msg.method && c.handlers.has(msg.method)) {
                c.handlers.get(msg.method)(msg.params);
            }
        });
        return c;
    }

    send(method, params = {}) {
        const id = ++this.id;
        this.ws.send(JSON.stringify({ id, method, params }));
        return new Promise((ok, ng) => this.waiting.set(id, { ok, ng }));
    }

    on(method, fn) { this.handlers.set(method, fn); }

    // ページ内で式を評価して値を取り出す（Promise も待つ）
    async eval(expr) {
        const r = await this.send('Runtime.evaluate',
            { expression: expr, awaitPromise: true, returnByValue: true });
        if (r.exceptionDetails) {
            throw new Error('ページ内 eval 失敗: ' + (r.exceptionDetails.text || ''));
        }
        return r.result.value;
    }

    close() { try { this.ws.close(); } catch { /* 片付けなので握りつぶす */ } }
}

// 空きポートを取る（:9222 / :9223 の debug Chrome と喧嘩させない）
import { createServer } from 'node:net';
function freePort() {
    return new Promise((ok) => {
        const s = createServer();
        s.listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => ok(p)); });
    });
}

function chromeBin() {
    for (const c of ['google-chrome', 'chromium', 'chromium-browser']) {
        try { execFileSync('which', [c], { stdio: 'pipe' }); return c; } catch { /* 次を試す */ }
    }
    throw new Error('google-chrome / chromium が見つかりません');
}

async function main() {
    await ensureVivify(opt.port);

    const port = await freePort();
    // 専用プロファイル必須。Chrome 136+ は普段使いのプロファイルで CDP を無効化するうえ、
    // 同じ user-data-dir は1インスタンスしか持てない（:9222 の debug Chrome を壊さない）。
    const profile = mkdtempSync(join(tmpdir(), 'md2pdf-'));
    const chrome = spawn(chromeBin(), [
        '--headless=new', `--remote-debugging-port=${port}`, `--user-data-dir=${profile}`,
        '--no-first-run', '--no-default-browser-check', '--disable-gpu',
        '--hide-scrollbars', 'about:blank',
    ], { stdio: 'ignore' });

    const cleanup = () => {
        try { chrome.kill(); } catch { /* 既に落ちている */ }
        if (!opt.keep) { try { rmSync(profile, { recursive: true, force: true }); } catch { /* 消せなくても害はない */ } }
    };
    process.on('exit', cleanup);
    process.on('SIGINT', () => { cleanup(); process.exit(130); });

    // DevTools の口が開くまで待つ
    let wsUrl = null;
    for (let i = 0; i < 80; i++) {
        await new Promise((r) => setTimeout(r, 125));
        try {
            const v = await (await fetch(`http://127.0.0.1:${port}/json/version`,
                { signal: AbortSignal.timeout(500) })).json();
            wsUrl = v.webSocketDebuggerUrl;
            break;
        } catch { /* まだ listen していない */ }
    }
    if (!wsUrl) throw new Error('headless Chrome が起動しません');

    const browser = await CDP.attach(wsUrl);
    const { targetId } = await browser.send('Target.createTarget', { url: 'about:blank' });
    const info = await (await fetch(`http://127.0.0.1:${port}/json/list`)).json();
    const target = info.find((t) => t.id === targetId);
    const page = await CDP.attach(target.webSocketDebuggerUrl);

    await page.send('Page.enable');
    await page.send('Runtime.enable');

    // ページ内のエラーを拾って出す（図が出ない時の原因が見えるように）
    const pageErrors = [];
    page.on('Runtime.exceptionThrown', (p) => {
        pageErrors.push(p.exceptionDetails?.exception?.description
            || p.exceptionDetails?.text || 'unknown');
    });

    const url = `http://localhost:${opt.port}/viewer${encodeURI(src).replace(/#/g, '%23')}`;
    const loaded = new Promise((ok) => page.on('Page.loadEventFired', ok));
    await page.send('Page.navigate', { url });
    await loaded;

    // 図が描き終わるまで待つ。
    //   - kit のフェンス(wavedrom/chart/kvlist): MdPreviewKit.pending() が 0 になる
    //   - mermaid: <pre class="mermaid"> が <svg> に置き換わる
    //   - 画像: <img> の complete
    // 「待たずに撮ると図が空の PDF ができる」のが一番こわい失敗なので、
    // timeout したら成功扱いにせず警告を出す。
    const deadline = Date.now() + opt.timeout * 1000;
    let ready = false;
    let state = null;
    while (Date.now() < deadline) {
        state = await page.eval(`(() => {
            const kit = window.MdPreviewKit;
            return {
                // kit のフェンス。pending() は core.js が registry を見て答える。
                // 古い core.js を掴んだサーバだと関数が無いので、その旨を返す
                // （「0 件」と区別する。黙って成功扱いにすると図抜けを見逃す）。
                fences: (kit && typeof kit.pending === 'function') ? kit.pending() : null,
                // mermaid は描画後も <pre class="mermaid"> のまま中身が <svg> に
                // 変わり、data-processed が付く。要素の有無で見ると永久に終わらない。
                mermaid: document.querySelectorAll('pre.mermaid:not([data-processed])').length,
                images: [...document.images].filter((i) => !i.complete).length,
                doc: document.readyState,
            };
        })()`);
        // fences が null = 古い core.js で確認できない。確認できないものを待ち続けても
        // 30s 無駄にするだけなので「見られない」と警告して他の条件で進む。
        const fencesOk = state.fences === 0 || state.fences === null;
        ready = state.doc === 'complete' && state.mermaid === 0
            && state.images === 0 && fencesOk;
        if (ready) break;
        await new Promise((r) => setTimeout(r, 200));
    }
    if (state && state.fences === null) {
        console.error('注意: MdPreviewKit.pending() がありません。kit のフェンス'
            + '(wavedrom/chart/kvlist)の描画完了を確認できませんでした。'
            + ' vivify-server が古い core.js を読み込んだままの可能性があります'
            + '（pkill vivify-server で落とすと次回読み直します）');
    }
    if (!ready) {
        const d = state || {};
        console.error(`警告: ${opt.timeout}s 以内に描画が終わりませんでした`
            + `（未描画フェンス=${d.fences ?? '不明'} mermaid=${d.mermaid ?? '?'}`
            + ` 未読込画像=${d.images ?? '?'} readyState=${d.doc ?? '?'}）。`
            + ' 図が欠けた PDF になっている可能性があります（--timeout で延ばせます）');
    }

    // 印刷用スタイルを被せる（元の CSS は触らない）
    const css = readFileSync(PRINT_CSS, 'utf8');
    await page.eval(`(() => {
        const s = document.createElement('style');
        s.id = 'md2pdf-print';
        s.textContent = ${JSON.stringify(css)};
        document.head.appendChild(s);
        return true;
    })()`);
    // スタイル適用後のレイアウト確定を1フレーム待つ
    await page.eval('new Promise(r => requestAnimationFrame(() => requestAnimationFrame(r)))');

    const [w, h] = PAPER[opt.paper];
    const m = toInch(opt.margin);
    // ページ番号を出すときだけ下余白を広げる（フッタは余白の中に描かれるので、
    // 余白が足りないと本文に重なる or 番号が切れる）
    const footH = opt.pageNumbers ? Math.max(m, 0.5) : m;
    const params = {
        printBackground: true,
        paperWidth: w, paperHeight: h,
        marginTop: m, marginBottom: footH, marginLeft: m, marginRight: m,
        landscape: opt.landscape,
        displayHeaderFooter: opt.pageNumbers,
        // headerTemplate を空にしないと Chrome が既定(日付・タイトル)を出す
        headerTemplate: '<div></div>',
        footerTemplate: opt.pageNumbers
            ? '<div style="width:100%;font-size:9px;color:#666;text-align:center;'
              + 'font-family:sans-serif;">'
              + '<span class="pageNumber"></span> / <span class="totalPages"></span></div>'
            : '<div></div>',
    };
    const { data } = await page.send('Page.printToPDF', params);
    writeFileSync(out, Buffer.from(data, 'base64'));

    page.close();
    browser.close();
    cleanup();

    if (pageErrors.length) {
        console.error('ページ内エラー:\n  ' + pageErrors.slice(0, 5).join('\n  '));
    }
    const kb = (readFileSync(out).length / 1024).toFixed(0);
    console.log(`${out}  (${kb} KB, ${opt.paper.toUpperCase()}`
        + `${opt.landscape ? '横' : ''}, 余白 ${opt.margin}`
        + `${opt.pageNumbers ? ', ページ番号あり' : ''})`);
    process.exit(0);
}

main().catch((e) => { console.error('md2pdf: ' + e.message); process.exit(1); });
