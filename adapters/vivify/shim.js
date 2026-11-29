/* Vivify アダプタ — ホスト固有の処理をここに閉じ込める
 *
 * core は VS Code の契約（`vscode.markdown.updateContent` イベント）だけを知っている。
 * Vivify は ws で #body-content を差し替えるので、それを検出して同名イベントに翻訳する。
 * 「厳しい方(VS Code)を正とし、緩い方にシムを被せる」— 逆向きにはしない。
 */
(function () {
    'use strict';

    // ---- 更新検出: Vivify の ws UPDATE → VS Code 互換イベント ----
    function installUpdateBridge() {
        var container = document.getElementById('body-content');
        if (!container) return;
        var pending = false;
        new MutationObserver(function () {
            if (pending) return;
            pending = true;
            setTimeout(function () {
                pending = false;
                window.dispatchEvent(new Event('vscode.markdown.updateContent'));
            }, 0);
        }).observe(container, { childList: true, subtree: true });
    }

    // ---- nvim-server(:9998) からの pull 要求に応答するブリッジ ----
    // 親 client は別オリジンなので contentWindow 直読みができず postMessage 経由になる。
    // :PreviewErrors / :PreviewSvg / :PreviewEval がこれを使う。
    //
    // ここには eval がある。core に置いていない理由:
    //   - nvim-server 専用のデバッグ機能で、共通のレンダリング経路ではない
    //   - VS Code では CSP で動かないし、そもそも不要（拡張ホストと直接話せる）
    // 「フェンスの中身を評価する」のとは別物で、評価対象は自分が :PreviewEval で
    // 明示的に送ったコードに限られる。
    function installNvimServerBridge() {
        if (window.__vivGlueBridge) return;
        window.__vivGlueBridge = true;
        window.addEventListener('message', function (ev) {
            var d = ev.data;
            if (!d || d.__nvimServer !== true) return;

            if (d.kind === 'eval') {
                var er = { __vivGlue: true, token: d.token, want: 'eval' };
                try {
                    var v = (0, eval)(d.code);
                    er.result = (typeof v === 'object' && v !== null)
                        ? JSON.stringify(v) : String(v);
                } catch (e) {
                    er.error = String(e);
                }
                try {
                    (ev.source || window.parent).postMessage(er, ev.origin || '*');
                } catch (_) { /* 送れなくても致命ではない */ }
                return;
            }

            if (d.kind !== 'collect') return;
            var reply = { __vivGlue: true, token: d.token, want: d.want };
            if (d.want === 'svg') {
                // 描画に成功した SVG。chart は canvas(ビットマップ)なのでここには載らない。
                reply.svgs = [].slice.call(
                    document.querySelectorAll('.viv-wavedrom svg, .viv-ladder svg')
                ).map(function (el, i) { return { index: i, svg: el.outerHTML }; });
            } else {
                reply.errors = [].slice.call(
                    document.querySelectorAll('.viv-render-error')
                ).map(function (el, i) {
                    return {
                        index: i,
                        kind: el.dataset.vivKind || '',
                        message: el.dataset.vivMessage || el.textContent
                    };
                });
            }
            try {
                (ev.source || window.parent).postMessage(reply, ev.origin || '*');
            } catch (_) { /* 送れなくても致命ではない */ }
        });
    }

    // ---- 直せる図（.fig.svg・.drawio.svg 等）と画像を押すと、claude-desk の直す画面（画像は注釈）へ ----
    // Vivify は画像を出すだけなので、押した時に claude-desk の直す画面（/figedit が種類で振り分ける）へ移る。
    // claude-desk の場所は window.MDKIT_FIG_EDIT（既定 http://localhost:8770/figedit?p=）。
    var FIG_RE = /\.fig\.(svg|png|jpe?g)$|\.drawio(\.svg|\.png)?$|\.(png|jpe?g|webp|gif|bmp)$/i;  // 画像は注釈（レタッチ）
    function figPath(img) {
        try {
            var u = new URL(img.src, location.href);
            if (u.host !== location.host) return '';
            var p = decodeURIComponent(u.pathname).replace(/^\/viewer/, '');
            if (p.indexOf('/~/') === 0) p = p.slice(1);  // Vivify は家の下を /viewer/~/… で出す（claude-desk は ~ を読める）
            return FIG_RE.test(p) ? p : '';
        } catch (_) { return ''; }
    }
    function installFigEdit() {
        var base = window.MDKIT_FIG_EDIT || 'http://localhost:8770/figedit?p=';  // 直す画面へそのまま
        var mark = function () {
            var imgs = document.querySelectorAll('img:not([data-fig-edit])');
            for (var i = 0; i < imgs.length; i++) {
                var img = imgs[i], p = figPath(img);
                img.setAttribute('data-fig-edit', p ? '1' : '0');
                if (!p) continue;
                var a = document.createElement('a');
                var md = decodeURIComponent(location.pathname).replace(/^\/viewer/, '');
                if (md.indexOf('/~/') === 0) md = md.slice(1);
                a.href = base + encodeURIComponent(p) + (/\.(md|markdown)$/i.test(md) ? '&md=' + encodeURIComponent(md) : '');  // md の画像の差し替え用
                a.title = '押すと直す画面へ（claude-desk）';
                a.style.cssText = 'position:relative;display:inline-block';
                var b = document.createElement('span');
                b.textContent = '✏';
                b.style.cssText = 'position:absolute;top:3px;right:3px;padding:0 4px;border-radius:4px;background:rgba(127,127,127,.25);color:#fff;font-size:11px;line-height:1.5;opacity:.45';
                a.onmouseenter = function () { b.style.opacity = '.95'; }; a.onmouseleave = function () { b.style.opacity = '.45'; };
                img.parentNode.insertBefore(a, img);
                a.appendChild(img);
                a.appendChild(b);
            }
        };
        mark();
        window.addEventListener('vscode.markdown.updateContent', mark);
    }

    function init() {
        installUpdateBridge();
        installNvimServerBridge();
        installFigEdit();
    }

    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', init);
    } else {
        init();
    }
})();
