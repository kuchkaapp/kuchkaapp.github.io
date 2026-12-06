/**
 * ============================================================================
 *  KUCHKA DEBUG ADMIN v1.0 — плавающая дебаг-админка
 * ============================================================================
 *  Плавающая иконка (шестерёнка), которую можно перетаскивать по экрану.
 *  Позиция сохраняется в localStorage. Открывает панель отладки:
 *
 *    [Обзор]    версия сервера, слот, аккаунт, прогресс, счётчики
 *    [Игрок]    изменение данных: уровень, золото, алмазы, имя
 *    [Герои]    список героев, правка Rare/Grade, добавление героя
 *    [Кампания] установка прогресса кампании (глава/уровень)
 *    [Сюжет]    прогресс сюжета: сброс, открыть всё, пройти всё, открыть окно
 *    [Данные]   экспорт/импорт сохранения JSON
 *    [Действия] сброс сохранения, verbose-лог, перезагрузка
 *    [Лог]      журнал событий псевдо-сервера
 *
 *  Работает поверх канваса игры (DOM + высокий z-index), не мешает вводу:
 *  панель скрыта до клика по иконке. Горячая клавиша Ctrl+Shift+D.
 * ============================================================================
 */
(function () {
    'use strict';

    var LS_POS_KEY = 'kuchka_dbg_pos_v1';

    /* ---------- ожидание PseudoServer (загружаемся рядом с ним) ---------- */
    function whenReady(cb) {
        var tries = 0;
        (function poll() {
            if (window.PseudoServer) { cb(); return; }
            if (++tries > 400) return; // ~20 c, дальше не ждём
            setTimeout(poll, 50);
        })();
    }

    whenReady(function () { init(); });

    function init() {
        var PS = window.PseudoServer;

        /* ================= общие утилиты ================= */
        function lsGet(k, d) { try { var v = localStorage.getItem(k); return v ? JSON.parse(v) : d; } catch (e) { return d; } }
        function lsSet(k, v) { try { localStorage.setItem(k, JSON.stringify(v)); } catch (e) { /* noop */ } }
        function esc(s) {
            return String(s === undefined || s === null ? '' : s)
                .replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
        }
        function el(tag, cls, html) {
            var e = document.createElement(tag);
            if (cls) e.className = cls;
            if (html !== undefined) e.innerHTML = html;
            return e;
        }

        /* ================= стили ================= */
        var css = [
            '#kuchka-dbg-icon{position:fixed;z-index:2147483000;width:44px;height:44px;border-radius:50%;',
            'background:linear-gradient(145deg,#2b6cb0,#1a365d);border:2px solid #63b3ed;cursor:grab;',
            'box-shadow:0 2px 10px rgba(0,0,0,.55);display:flex;align-items:center;justify-content:center;',
            'user-select:none;-webkit-user-select:none;touch-action:none;opacity:.85;transition:opacity .15s;}',
            '#kuchka-dbg-icon:hover{opacity:1;}',
            '#kuchka-dbg-icon:active{cursor:grabbing;}',
            '#kuchka-dbg-icon svg{width:26px;height:26px;pointer-events:none;}',
            '#kuchka-dbg-panel{position:fixed;z-index:2147483001;width:400px;max-width:96vw;height:480px;max-height:80vh;',
            'background:#14181f;border:1px solid #2d3748;border-radius:10px;color:#e2e8f0;',
            "font:13px/1.45 'Segoe UI',Arial,sans-serif;display:none;flex-direction:column;",
            'box-shadow:0 8px 32px rgba(0,0,0,.65);overflow:hidden;}',
            '#kuchka-dbg-head{display:flex;align-items:center;justify-content:space-between;',
            'padding:8px 12px;background:#1a202c;border-bottom:1px solid #2d3748;cursor:move;flex:0 0 auto;}',
            '#kuchka-dbg-head b{color:#63b3ed;font-size:14px;}',
            '#kuchka-dbg-close{cursor:pointer;color:#a0aec0;font-size:18px;padding:0 6px;border:none;background:none;}',
            '#kuchka-dbg-close:hover{color:#f56565;}',
            '#kuchka-dbg-tabs{display:flex;flex-wrap:wrap;gap:2px;padding:6px 8px;background:#1a202c;border-bottom:1px solid #2d3748;flex:0 0 auto;}',
            '.kdb-tab{padding:4px 9px;border-radius:6px;cursor:pointer;background:#2d3748;color:#cbd5e0;border:none;font-size:12px;}',
            '.kdb-tab:hover{background:#4a5568;}',
            '.kdb-tab.active{background:#2b6cb0;color:#fff;}',
            '#kuchka-dbg-body{flex:1 1 auto;overflow-y:auto;padding:10px 12px;}',
            '#kuchka-dbg-body::-webkit-scrollbar{width:8px;}',
            '#kuchka-dbg-body::-webkit-scrollbar-thumb{background:#4a5568;border-radius:4px;}',
            '.kdb-row{display:flex;align-items:center;gap:8px;margin:6px 0;flex-wrap:wrap;}',
            '.kdb-row label{flex:0 0 118px;color:#a0aec0;font-size:12px;}',
            '.kdb-row input[type=text],.kdb-row input[type=number]{flex:1 1 130px;background:#1a202c;border:1px solid #4a5568;',
            'border-radius:5px;color:#e2e8f0;padding:5px 8px;font-size:13px;min-width:0;}',
            '.kdb-row input:focus{outline:none;border-color:#63b3ed;}',
            '.kdb-btn{padding:5px 12px;border-radius:6px;border:none;cursor:pointer;font-size:12.5px;background:#2b6cb0;color:#fff;}',
            '.kdb-btn:hover{background:#2c5282;}',
            '.kdb-btn.green{background:#276749;}',
            '.kdb-btn.red{background:#9b2c2c;}',
            '.kdb-btn.gray{background:#4a5568;}',
            '.kdb-btn:hover{filter:brightness(1.15);}',
            '.kdb-sec{margin:10px 0 4px;color:#63b3ed;font-weight:600;font-size:12.5px;text-transform:uppercase;letter-spacing:.4px;}',
            '.kdb-info{background:#1a202c;border:1px solid #2d3748;border-radius:6px;padding:8px 10px;margin:6px 0;',
            'font-size:12.5px;white-space:pre-wrap;word-break:break-word;color:#cbd5e0;}',
            '.kdb-log{background:#0d1117;border:1px solid #2d3748;border-radius:6px;padding:8px 10px;margin:6px 0;',
            'font:11px/1.5 Consolas,monospace;white-space:pre-wrap;word-break:break-word;color:#9fb3c8;max-height:340px;overflow-y:auto;}',
            '.kdb-hero{display:flex;align-items:center;gap:6px;margin:4px 0;padding:5px 8px;background:#1a202c;border-radius:6px;font-size:12.5px;}',
            '.kdb-hero .nm{flex:1 1 auto;}',
            '.kdb-hero input{width:52px;background:#0d1117;border:1px solid #4a5568;border-radius:4px;color:#e2e8f0;padding:3px 5px;font-size:12px;}',
            '.kdb-toast{position:fixed;z-index:2147483002;left:50%;top:14%;transform:translateX(-50%);background:#2b6cb0;color:#fff;',
            'padding:8px 18px;border-radius:8px;font:13px Segoe UI,Arial;box-shadow:0 4px 16px rgba(0,0,0,.5);opacity:.96;}',
            '.kdb-status-ok{color:#68d391;} .kdb-status-warn{color:#f6e05e;} .kdb-status-err{color:#fc8181;}'
        ].join('\n');
        var style = document.createElement('style');
        style.textContent = css;
        document.head.appendChild(style);

        /* ================= плавающая иконка ================= */
        var icon = el('div', '', '<svg viewBox="0 0 24 24" fill="#bee3f8"><path d="M12 15.5A3.5 3.5 0 0 1 8.5 12 3.5 3.5 0 0 1 12 8.5a3.5 3.5 0 0 1 3.5 3.5 3.5 3.5 0 0 1-3.5 3.5m7.43-2.53c.04-.32.07-.64.07-.97 0-.33-.03-.66-.07-1l2.11-1.63c.19-.15.24-.42.12-.64l-2-3.46c-.12-.22-.39-.31-.61-.22l-2.49 1c-.52-.39-1.06-.73-1.69-.98l-.37-2.65A.506.506 0 0 0 14 2h-4c-.25 0-.46.18-.5.42l-.37 2.65c-.63.25-1.17.59-1.69.98l-2.49-1c-.22-.09-.49 0-.61.22l-2 3.46c-.13.22-.07.49.12.64L4.57 11c-.04.34-.07.67-.07 1 0 .33.03.65.07.97l-2.11 1.66c-.19.15-.25.42-.12.64l2 3.46c.12.22.39.3.61.22l2.49-1.01c.52.4 1.06.74 1.69.99l.37 2.65c.04.24.25.42.5.42h4c.25 0 .46-.18.5-.42l.37-2.65c.63-.26 1.17-.59 1.69-.99l2.49 1.01c.22.08.49 0 .61-.22l2-3.46c.12-.22.07-.49-.12-.64l-2.11-1.66Z"/></svg>');
        icon.id = 'kuchka-dbg-icon';
        document.body.appendChild(icon);

        /* восстановление позиции */
        var pos = lsGet(LS_POS_KEY, null);
        if (!pos || pos.x === undefined) {
            pos = { x: window.innerWidth - 64, y: 84 };
        }
        clampPos();
        applyPos();

        function applyPos() { icon.style.left = pos.x + 'px'; icon.style.top = pos.y + 'px'; }
        function clampPos() {
            var m = 8;
            pos.x = Math.max(m, Math.min(window.innerWidth - 52, pos.x));
            pos.y = Math.max(m, Math.min(window.innerHeight - 52, pos.y));
        }
        window.addEventListener('resize', function () { clampPos(); applyPos(); });

        /* перетаскивание (мышь + тач), отличаем клик от драга */
        var drag = { on: false, moved: false, dx: 0, dy: 0, px: 0, py: 0 };
        function dragStart(x, y) {
            drag.on = true; drag.moved = false;
            drag.px = x; drag.py = y;
            drag.dx = x - pos.x; drag.dy = y - pos.y;
        }
        function dragMove(x, y) {
            if (!drag.on) return;
            if (Math.abs(x - drag.px) + Math.abs(y - drag.py) > 6) drag.moved = true;
            pos.x = x - drag.dx; pos.y = y - drag.dy;
            clampPos(); applyPos();
        }
        function dragEnd() {
            if (!drag.on) return;
            drag.on = false;
            if (drag.moved) lsSet(LS_POS_KEY, pos);
            else togglePanel();
        }
        icon.addEventListener('mousedown', function (e) { e.preventDefault(); dragStart(e.clientX, e.clientY); });
        window.addEventListener('mousemove', function (e) { dragMove(e.clientX, e.clientY); });
        window.addEventListener('mouseup', function () { dragEnd(); });
        icon.addEventListener('touchstart', function (e) {
            var t = e.touches[0]; dragStart(t.clientX, t.clientY);
        }, { passive: true });
        icon.addEventListener('touchmove', function (e) {
            var t = e.touches[0]; dragMove(t.clientX, t.clientY);
        }, { passive: true });
        icon.addEventListener('touchend', function () { dragEnd(); });

        /* ================= панель ================= */
        var panel = el('div');
        panel.id = 'kuchka-dbg-panel';
        panel.innerHTML =
            '<div id="kuchka-dbg-head"><b>Дебаг-админка · PseudoServer v' + esc(PS.version) + '</b>' +
            '<button id="kuchka-dbg-close" title="Закрыть">✕</button></div>' +
            '<div id="kuchka-dbg-tabs"></div>' +
            '<div id="kuchka-dbg-body"></div>';
        document.body.appendChild(panel);

        var headEl = panel.querySelector('#kuchka-dbg-head');
        var bodyEl = panel.querySelector('#kuchka-dbg-body');
        var tabsEl = panel.querySelector('#kuchka-dbg-tabs');
        panel.querySelector('#kuchka-dbg-close').addEventListener('click', function () { hidePanel(); });

        /* перетаскивание панели за шапку */
        var pd = { on: false, dx: 0, dy: 0 };
        headEl.addEventListener('mousedown', function (e) {
            if (e.target.id === 'kuchka-dbg-close') return;
            var r = panel.getBoundingClientRect();
            pd.on = true; pd.dx = e.clientX - r.left; pd.dy = e.clientY - r.top;
            e.preventDefault();
        });
        window.addEventListener('mousemove', function (e) {
            if (!pd.on) return;
            var x = Math.max(4, Math.min(window.innerWidth - 120, e.clientX - pd.dx));
            var y = Math.max(4, Math.min(window.innerHeight - 60, e.clientY - pd.dy));
            panel.style.left = x + 'px'; panel.style.top = y + 'px';
            panel.style.right = 'auto'; panel.style.bottom = 'auto';
        });
        window.addEventListener('mouseup', function () { pd.on = false; });

        var panelPosInit = false;
        function showPanel() {
            panel.style.display = 'flex';
            if (!panelPosInit) {
                panelPosInit = true;
                // панель рядом с иконкой, но не за краем
                var x = Math.max(8, Math.min(window.innerWidth - 412, pos.x - 380));
                var y = Math.max(8, Math.min(window.innerHeight - 492, pos.y));
                panel.style.left = x + 'px'; panel.style.top = y + 'px';
            }
            renderTabs(); renderTab();
        }
        function hidePanel() { panel.style.display = 'none'; }
        function togglePanel() {
            if (panel.style.display === 'flex') hidePanel(); else showPanel();
        }

        /* ================= тосты ================= */
        function toast(msg, ms) {
            var t = el('div', 'kdb-toast', esc(msg));
            document.body.appendChild(t);
            setTimeout(function () { t.remove(); }, ms || 1600);
        }

        /* ================= вкладки ================= */
        var TABS = [
            { id: 'overview', name: 'Обзор', render: renderOverview },
            { id: 'player', name: 'Игрок', render: renderPlayer },
            { id: 'heroes', name: 'Герои', render: renderHeroes },
            { id: 'campaign', name: 'Кампания', render: renderCampaign },
            { id: 'plot', name: 'Сюжет', render: renderPlot },
            { id: 'data', name: 'Данные', render: renderData },
            { id: 'actions', name: 'Действия', render: renderActions },
            { id: 'log', name: 'Лог', render: renderLog }
        ];
        var curTab = 'overview';

        function renderTabs() {
            tabsEl.innerHTML = '';
            TABS.forEach(function (t) {
                var b = el('button', 'kdb-tab' + (t.id === curTab ? ' active' : ''), esc(t.name));
                b.addEventListener('click', function () { curTab = t.id; renderTabs(); renderTab(); });
                tabsEl.appendChild(b);
            });
        }
        function renderTab() { TABS.some(function (t) { if (t.id === curTab) { t.render(); return true; } return false; }); }

        /* helpers рендера */
        function row(label, inputHtml) {
            return '<div class="kdb-row"><label>' + esc(label) + '</label>' + inputHtml + '</div>';
        }
        function attr(id) {
            var st = PS.state;
            return (st.attrs && st.attrs[id] !== undefined) ? st.attrs[id] : '';
        }
        function info(html) { return '<div class="kdb-info">' + html + '</div>'; }

        /* ---------- Обзор ---------- */
        function renderOverview() {
            var st = PS.state;
            var prog = (PS.plot && PS.plot.progress) ? PS.plot.progress() : { new_pass_no: '?' };
            var done = PS.plot ? PS.plot.doneCount() : 0;
            var total = (PS.plot && PS.plot.cfg) ? PS.plot.cfg().flat.length : 0;
            var heroes = st.heroes || [];
            var acc = st.account || {};
            var statusCls = acc.uid ? 'kdb-status-ok' : 'kdb-status-warn';
            bodyEl.innerHTML =
                '<div class="kdb-sec">Состояние</div>' +
                info(
                    '<span class="' + statusCls + '">' + (acc.uid ? '● Аккаунт активен' : '○ Роль не создана') + '</span>\n' +
                    'Слот сохранения: <b>' + esc(PS.slot) + '</b>\n' +
                    'Версия псевдо-сервера: <b>v' + esc(PS.version) + '</b>\n' +
                    'Игрок: <b>' + esc(acc.name || '—') + '</b> (uid ' + esc(acc.uid || '—') + ')\n' +
                    'Уровень: <b>' + esc(attr(9) || '—') + '</b>   Золото: <b>' + esc(attr(8) || '—') + '</b>   Алмазы: <b>' + esc(attr(13) || '—') + '</b>'
                ) +
                '<div class="kdb-sec">Прогресс</div>' +
                info(
                    'Кампания: глава <b>' + esc((st.campaign && st.campaign.chapter_id) || '—') + '</b>, уровень <b>' + esc((st.campaign && st.campaign.pass_id) || '—') + '</b>\n' +
                    'Сюжет: пройдено уровней <b>' + done + '</b> из <b>' + total + '</b>\n' +
                    'Текущий уровень сюжета: <b>' + esc(prog.new_pass_no) + '</b>\n' +
                    'Героев: <b>' + heroes.length + '</b>\n' +
                    'Кэш ответов сервера: <b>' + Object.keys(st.cache || {}).length + '</b> сообщений'
                ) +
                '<div class="kdb-sec">Быстрые действия</div>' +
                '<div class="kdb-row">' +
                '<button class="kdb-btn green" id="kdb-open-story">Открыть сюжетный режим</button>' +
                '<button class="kdb-btn gray" id="kdb-refresh">Обновить</button>' +
                '</div>' +
                info('Подсказка: иконку-шестерёнку можно перетаскивать по экрану. ' +
                     'Позиция сохраняется. Клик — открыть/закрыть панель.');
            var b1 = bodyEl.querySelector('#kdb-open-story');
            b1.addEventListener('click', function () {
                var ok = PS.openStoryMode && PS.openStoryMode();
                hidePanel();
                toast(ok ? 'Сюжетный режим открывается…' : 'Окно недоступно, попробуйте после входа в игру');
            });
            bodyEl.querySelector('#kdb-refresh').addEventListener('click', renderTab);
        }

        /* ---------- Игрок ---------- */
        function renderPlayer() {
            var st = PS.state;
            bodyEl.innerHTML =
                '<div class="kdb-sec">Атрибуты роли</div>' +
                row('Имя', '<input type="text" id="kdb-p-name" value="' + esc((st.sattrs && st.sattrs.Name) || '') + '">') +
                row('Уровень (Grade 9)', '<input type="number" id="kdb-p-grade" value="' + esc(attr(9)) + '" min="1" max="999">') +
                row('Золото (Cash 8)', '<input type="number" id="kdb-p-cash" value="' + esc(attr(8)) + '">') +
                row('Алмазы (13)', '<input type="number" id="kdb-p-dia" value="' + esc(attr(13)) + '">') +
                row('Опыт (Exp 5)', '<input type="number" id="kdb-p-exp" value="' + esc(attr(5)) + '">') +
                row('VIP (7)', '<input type="number" id="kdb-p-vip" value="' + esc(attr(7)) + '" min="0" max="20">') +
                row('HeroCoin (14)', '<input type="number" id="kdb-p-hc" value="' + esc(attr(14)) + '">') +
                '<div class="kdb-row">' +
                '<button class="kdb-btn green" id="kdb-p-save">Сохранить</button>' +
                '<button class="kdb-btn" id="kdb-p-addres">Ресурсы +50к/+500</button>' +
                '</div>' +
                info('Изменения применяются сразу и сохраняются в localStorage. ' +
                     'Часть значений игрок видит после перезахода или в следующем синке (191).');
            bodyEl.querySelector('#kdb-p-save').addEventListener('click', function () {
                var st2 = PS.state;
                if (!st2.attrs) st2.attrs = {};
                if (!st2.sattrs) st2.sattrs = {};
                function num(id) { return parseInt(bodyEl.querySelector(id).value, 10) || 0; }
                st2.attrs[9] = num('#kdb-p-grade') || 1;
                st2.attrs[8] = num('#kdb-p-cash');
                st2.attrs[13] = num('#kdb-p-dia');
                st2.attrs[5] = num('#kdb-p-exp');
                st2.attrs[7] = num('#kdb-p-vip');
                st2.attrs[14] = num('#kdb-p-hc');
                var nm = bodyEl.querySelector('#kdb-p-name').value.trim();
                if (nm) {
                    st2.sattrs['Name'] = nm;
                    if (st2.account) st2.account.name = nm;
                }
                PS.save();
                toast('Данные игрока сохранены');
                renderTab();
            });
            bodyEl.querySelector('#kdb-p-addres').addEventListener('click', function () {
                var st2 = PS.state;
                if (!st2.attrs) st2.attrs = {};
                st2.attrs[8] = (parseInt(st2.attrs[8], 10) || 0) + 50000;
                st2.attrs[13] = (parseInt(st2.attrs[13], 10) || 0) + 500;
                PS.save();
                toast('Выдано: +50000 золота, +500 алмазов');
                renderTab();
            });
        }

        /* ---------- Герои ---------- */
        function renderHeroes() {
            var st = PS.state;
            var heroes = st.heroes || [];
            var heroCfg = (window.Conf && window.Conf.HeroData) || {};
            var html = '<div class="kdb-sec">Герои (' + heroes.length + ')</div>';
            heroes.forEach(function (h, i) {
                var nm = (heroCfg[String(h.heroNo)] || {}).Name || ('Герой ' + h.heroNo);
                html += '<div class="kdb-hero" data-i="' + i + '">' +
                    '<span class="nm">' + esc(nm) + ' <span style="color:#718096">№' + esc(h.heroNo) + ' · id ' + esc(h.id) + '</span></span>' +
                    '<label style="color:#a0aec0;font-size:11px">Rare</label><input type="number" class="kdb-h-rare" value="' + esc(h.rare || 1) + '" min="1" max="17">' +
                    '<label style="color:#a0aec0;font-size:11px">Grade</label><input type="number" class="kdb-h-grade" value="' + esc(h.grade || 1) + '" min="1" max="999">' +
                    '</div>';
            });
            html += '<div class="kdb-sec">Добавить героя</div>' +
                row('№ героя (HeroData)', '<input type="number" id="kdb-h-newno" value="206" min="1">') +
                '<div class="kdb-row"><button class="kdb-btn green" id="kdb-h-add">Добавить</button>' +
                '<button class="kdb-btn" id="kdb-h-save">Сохранить правки</button></div>' +
                info('Rare — редкость (влияет на статы), Grade — уровень героя. ' +
                     'Новые статы вступят в силу в следующем бою.');
            bodyEl.innerHTML = html;
            bodyEl.querySelector('#kdb-h-save').addEventListener('click', function () {
                var rows = bodyEl.querySelectorAll('.kdb-hero');
                Array.prototype.forEach.call(rows, function (r) {
                    var i = +r.getAttribute('data-i');
                    if (!st.heroes[i]) return;
                    st.heroes[i].rare = parseInt(r.querySelector('.kdb-h-rare').value, 10) || 1;
                    st.heroes[i].grade = parseInt(r.querySelector('.kdb-h-grade').value, 10) || 1;
                });
                PS.save();
                toast('Герои сохранены');
            });
            bodyEl.querySelector('#kdb-h-add').addEventListener('click', function () {
                var no = parseInt(bodyEl.querySelector('#kdb-h-newno').value, 10) || 0;
                if (!no || !(window.Conf && window.Conf.HeroData && window.Conf.HeroData[String(no)])) {
                    toast('Нет героя №' + no + ' в HeroData');
                    return;
                }
                var st2 = PS.state;
                var nextId = 90001;
                (st2.heroes || []).forEach(function (h) { nextId = Math.max(nextId, parseInt(h.id, 10) + 1); });
                st2.heroes.push({ id: String(nextId), heroNo: no, rare: 1, grade: 1, score: 1000 });
                PS.save();
                toast('Герой №' + no + ' добавлен');
                renderTab();
            });
        }

        /* ---------- Кампания ---------- */
        function renderCampaign() {
            var st = PS.state;
            var camp = st.campaign || { chapter_id: 101, pass_id: 1010001 };
            bodyEl.innerHTML =
                '<div class="kdb-sec">Прогресс кампании</div>' +
                row('Глава (chapter_id)', '<input type="number" id="kdb-c-ch" value="' + esc(camp.chapter_id) + '" min="1">') +
                row('Уровень (pass_id)', '<input type="number" id="kdb-c-pass" value="' + esc(camp.pass_id) + '" min="1">') +
                '<div class="kdb-row"><button class="kdb-btn green" id="kdb-c-save">Сохранить</button>' +
                '<button class="kdb-btn gray" id="kdb-c-reset">Сбросить на начало</button></div>' +
                info('pass_id = глава*10000 + номер уровня (например 1010001 = глава 101, уровень 1-1). ' +
                     'После сохранения перезайдите в игру или откройте карту кампании заново.');
            bodyEl.querySelector('#kdb-c-save').addEventListener('click', function () {
                var ch = parseInt(bodyEl.querySelector('#kdb-c-ch').value, 10) || 101;
                var ps = parseInt(bodyEl.querySelector('#kdb-c-pass').value, 10) || (ch * 10000 + 1);
                PS.state.campaign = { chapter_id: ch, pass_id: ps };
                PS.save();
                toast('Прогресс кампании: глава ' + ch + ', уровень ' + ps);
            });
            bodyEl.querySelector('#kdb-c-reset').addEventListener('click', function () {
                PS.state.campaign = { chapter_id: 101, pass_id: 1010001 };
                PS.save();
                toast('Кампания сброшена на 101-1');
                renderTab();
            });
        }

        /* ---------- Сюжет ---------- */
        function renderPlot() {
            var prog = PS.plot ? PS.plot.progress() : { new_pass_no: 1, new_chap_id: 1, new_pass_id: 0 };
            var done = PS.plot ? PS.plot.doneCount() : 0;
            var cfg = PS.plot ? PS.plot.cfg() : { flat: [], chapters: [] };
            var chs = (cfg.chapters || []).map(function (c) { return c.chapter_name; }).join(', ');
            bodyEl.innerHTML =
                '<div class="kdb-sec">Сюжетный режим (герои)</div>' +
                info(
                    'Главы: <b>' + cfg.chapters.length + '</b> — ' + esc(chs) + '\n' +
                    'Уровней всего: <b>' + cfg.flat.length + '</b>, пройдено: <b>' + done + '</b>\n' +
                    'Текущий: уровень <b>' + esc(prog.new_pass_no) + '</b>, глава <b>' + esc(prog.new_chap_id) + '</b>'
                ) +
                '<div class="kdb-sec">Управление</div>' +
                '<div class="kdb-row">' +
                '<button class="kdb-btn green" id="kdb-pl-open">Открыть сюжет</button>' +
                '<button class="kdb-btn" id="kdb-pl-unlock">Открыть все уровни</button>' +
                '</div>' +
                '<div class="kdb-row">' +
                '<button class="kdb-btn" id="kdb-pl-complete">Пройти всё</button>' +
                '<button class="kdb-btn red" id="kdb-pl-reset">Сбросить сюжет</button>' +
                '</div>' +
                info('«Открыть сюжет» открывает окно сюжетного режима в игре. ' +
                     '«Открыть все уровни» — снимает блокировку, но уровни считаются непройденными. ' +
                     '«Пройти всё» — отмечает все уровни завершёнными. ' +
                     'Персонажи глав: Клара, Оракул, Силаф, Албейл, Хэйла и другие.');
            bodyEl.querySelector('#kdb-pl-open').addEventListener('click', function () {
                var ok = PS.openStoryMode && PS.openStoryMode();
                hidePanel();
                toast(ok ? 'Сюжетный режим открывается…' : 'Окно недоступно — войдите в игру');
            });
            bodyEl.querySelector('#kdb-pl-unlock').addEventListener('click', function () {
                if (PS.plot) { PS.plot.unlockAll(); toast('Все уровни сюжета открыты'); renderTab(); }
            });
            bodyEl.querySelector('#kdb-pl-complete').addEventListener('click', function () {
                if (PS.plot) { PS.plot.completeAll(); toast('Сюжет отмечен полностью пройденным'); renderTab(); }
            });
            bodyEl.querySelector('#kdb-pl-reset').addEventListener('click', function () {
                if (PS.plot) { PS.plot.reset(); toast('Прогресс сюжета сброшен'); renderTab(); }
            });
        }

        /* ---------- Данные ---------- */
        function renderData() {
            var json = PS.exportSave();
            bodyEl.innerHTML =
                '<div class="kdb-sec">Экспорт/импорт сохранения</div>' +
                '<textarea id="kdb-d-json" style="width:100%;height:210px;background:#0d1117;color:#9fb3c8;' +
                'border:1px solid #4a5568;border-radius:6px;padding:8px;font:11px/1.4 Consolas,monospace;' +
                'white-space:pre;overflow:auto">' + esc(json) + '</textarea>' +
                '<div class="kdb-row">' +
                '<button class="kdb-btn" id="kdb-d-copy">Обновить из текущего</button>' +
                '<button class="kdb-btn green" id="kdb-d-import">Импортировать</button>' +
                '</div>' +
                info('Импорт применяет JSON из поля выше (сохранение слота). После импорта нужна перезагрузка страницы.');
            bodyEl.querySelector('#kdb-d-copy').addEventListener('click', function () {
                bodyEl.querySelector('#kdb-d-json').value = PS.exportSave();
                toast('Обновлено');
            });
            bodyEl.querySelector('#kdb-d-import').addEventListener('click', function () {
                var ok = PS.importSave(bodyEl.querySelector('#kdb-d-json').value);
                toast(ok ? 'Импортировано. Перезагрузите страницу.' : 'Ошибка: некорректный JSON');
            });
        }

        /* ---------- Действия ---------- */
        function renderActions() {
            bodyEl.innerHTML =
                '<div class="kdb-sec">Отладка</div>' +
                '<div class="kdb-row">' +
                '<button class="kdb-btn" id="kdb-a-verbose">Verbose-лог: ' + (PS.isVerbose && PS.isVerbose() ? 'ВКЛ' : 'выкл') + '</button>' +
                '<button class="kdb-btn" id="kdb-a-dump">dump() в консоль</button>' +
                '</div>' +
                '<div class="kdb-sec">Опасная зона</div>' +
                '<div class="kdb-row">' +
                '<button class="kdb-btn red" id="kdb-a-reset">Сбросить сохранение слота</button>' +
                '<button class="kdb-btn gray" id="kdb-a-reload">Перезагрузить страницу</button>' +
                '</div>' +
                info('«Сбросить сохранение» удаляет все данные слота "' + esc(PS.slot) +
                     '" (аккаунт, героев, кампанию, сюжет, ресурсы). При следующей загрузке будет создана новая роль.');
            bodyEl.querySelector('#kdb-a-verbose').addEventListener('click', function () {
                PS.setVerbose(!PS.isVerbose());
                renderTab();
                toast('Verbose-лог: ' + (PS.isVerbose() ? 'включён' : 'выключен'));
            });
            bodyEl.querySelector('#kdb-a-dump').addEventListener('click', function () {
                var d = PS.dump();
                try { console.log('[DebugAdmin] dump:', d); } catch (e) { /* noop */ }
                toast('dump() выведен в консоль (F12)');
            });
            bodyEl.querySelector('#kdb-a-reset').addEventListener('click', function () {
                if (window.confirm && !window.confirm('Удалить сохранение слота "' + PS.slot + '"?')) return;
                PS.reset();
                toast('Сохранение сброшено. Перезагрузка…');
                setTimeout(function () { location.reload(); }, 800);
            });
            bodyEl.querySelector('#kdb-a-reload').addEventListener('click', function () {
                location.reload();
            });
        }

        /* ---------- Лог ---------- */
        function renderLog() {
            var st = PS.state;
            var lines = (st.log || []).slice(-60);
            var html = '';
            lines.forEach(function (l) {
                var t = new Date(+String(l).split(' ')[0] || Date.now());
                var hh = ('0' + t.getHours()).slice(-2) + ':' + ('0' + t.getMinutes()).slice(-2) + ':' + ('0' + t.getSeconds()).slice(-2);
                html += hh + '  ' + esc(String(l).split(' ').slice(1).join(' ')) + '\n';
            });
            bodyEl.innerHTML =
                '<div class="kdb-sec">Журнал событий (последние ' + lines.length + ')</div>' +
                '<div class="kdb-log">' + (html || '— пусто —') + '</div>' +
                '<div class="kdb-row"><button class="kdb-btn gray" id="kdb-l-refresh">Обновить</button></div>';
            bodyEl.querySelector('#kdb-l-refresh').addEventListener('click', renderTab);
        }

        /* ================= горячая клавиша ================= */
        window.addEventListener('keydown', function (e) {
            // Ctrl+Shift+D — открыть/закрыть админку
            if (e.ctrlKey && e.shiftKey && (e.key === 'D' || e.key === 'd')) {
                e.preventDefault();
                togglePanel();
            }
        });

        console.log('%c[DebugAdmin] v1.0 готов — плавающая иконка на экране, горячая клавиша Ctrl+Shift+D',
            'color:#63b3ed;font-weight:bold');
    }
})();
