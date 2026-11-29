/* claude-desk アダプタ — claude-desk の /view（md を HTML にして右の窓・スマホに出す）用
 *
 * /view は md が書き換わると #body-content の中身を差し替える（claude-desk 側の見張り）。
 * それを検出して VS Code 互換のイベントに翻訳するだけ（Vivify のシムと同じ考え。core はホストを知らない）。
 * nvim-server のブリッジ（eval を含む）はここには持ち込まない。
 */
(function () {
    'use strict';
    function init() {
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
    if (document.readyState === 'loading') {
        document.addEventListener('DOMContentLoaded', init);
    } else {
        init();
    }
})();
