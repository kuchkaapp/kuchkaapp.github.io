/**
 * ============================================================================
 *  KUCHKA STORY SERVER v1.2 — восстановление сюжетного режима (герои)
 * ============================================================================
 *  Работает поверх PseudoServer v1.4, НЕ изменяя его. Подключается в manifest
 *  сразу после pseudo-server.js (до библиотек игры) и:
 *
 *    1. Оборачивает window.WebSocket (который уже подменён pseudo-server на
 *       PseudoWebSocket). У исходящих пакетов клиента проверяется msgId:
 *         - СЮЖЕТНЫЕ сообщения (914/915/1461/1462/1463/1485/1486/1487/1496)
 *           обрабатываются здесь полностью, до псевдо-сервера;
 *         - 103 confirmstart и 102 finish с fid 71xxx (сюжетные бои) — здесь,
 *           остальные проходят в v1.4 (кампания не затронута);
 *         - 5 (верификация гейтвея) — как обычно, плюс ПУШ 802 (тема) и
 *           ПУШ 1488 (активность сюжета) после штатных пушей 181/56.
 *
 *    2. Строит сюжетный режим из серверных таблиц клиента (window.Conf):
 *         - главы/уровни:  Conf.PlotPassData (108 Клара, 109 Сумер. лес и
 *           Оракул, 110 Силаф, 111 Исток энергии, 112 Эльфийские земли,
 *           118 Забытые руины, 605 Хэйла);
 *         - персонажи:      Conf.HeroData (имена и портреты: Клара 3001,
 *           Оракул 6005, Силаф 1004, Албейл 3017, Хэйла 1009);
 *         - враги:          Conf.BattleData (реальные составы монстров);
 *         - награды:        Conf.RewardData.
 *
 *    3. НУМЕРАЦИЯ (требование клиента):
 *         chapter_id  — ПОЗИЦИЯ главы в списке (1..N): клиент делает
 *                       chapter_info[chapter_id-1] и грузит plot_chapter_nameN;
 *         pass_no     — ГЛОБАЛЬНЫЙ сквозной номер уровня (1..11);
 *         pass_id     — номер уровня внутри главы;
 *         unlock      — день разблокировки главы (сравнивается с day_no);
 *         new_chap_id — позиция текущей главы; new_pass_id — уровень в главе.
 *       Оригинальные номера PlotPassData (108…) хранятся в src_chapter.
 *
 *    4. Протокол сюжета (act_type 136, боевой тип 71):
 *         802  push  S2c_themeact_tablist        — тема активности
 *         914        S2c_themeact_maincfg        — конфиг темы (вкладка)
 *         915        S2c_themeact_viewcfg        — ClassName="PlotMainView",
 *                      Param=[1,290,160,160] (Param[0]=1 -> игра сама открывает
 *                      промо-окно PlotActView1 после входа)
 *         1488 push  S2c_heroplot_act_push       — активность открыта,
 *                      plot_get_way_no=136 (Conf.ItemWayData[136].Id совпадает
 *                      с iway id -> кнопка промо-окна ведёт в сюжет)
 *         1462       S2c_heroplot_mainui         — главы/уровни/записи
 *         1463       S2c_heroplot_play           — диалоги сюжета
 *         1461       S2c_heroplot_plot_is_success— диалог просмотрен
 *         1486       battle.S2c_display          — предпросмотр боя (fid 71xxx)
 *         103  ->    пуш 104 battle.S2c_start    — старт боя (враги уровня)
 *         102        battle.S2c_finish + ПУШ 1489 S2c_heroplot_battle_win_push
 *         1485       S2c_heroplot_is_success     — награда главы
 *         1496       S2c_heroplot_chap_reward_ui — состояния наград глав
 *         1487       S2c_heroplot_battle_record  — записи боёв
 *
 *    5. Прогресс сюжета хранится в localStorage (свой неймспейс) и переживает
 *       перезагрузку. API для дебаг-админки: window.PseudoServer.plot
 *       (progress / doneCount / cfg / reset / unlockAll / completeAll) и
 *       window.PseudoServer.openStoryMode() — открытие окна сюжета с обходом
 *       funcId-блокировки (ThemeActivityView.funcId=1150 требует 20 уровень).
 * ============================================================================
 */
(function () {
    'use strict';

    var VERSION = '1.2';
    var TAG = '%c[StoryServer]';
    var TAG_STYLE = 'color:#b7791f;font-weight:bold';

    function log() {
        var args = Array.prototype.slice.call(arguments);
        args.unshift(TAG + ' v' + VERSION, TAG_STYLE);
        try { console.log.apply(console, args); } catch (e) { /* noop */ }
    }
    function warn() {
        var args = Array.prototype.slice.call(arguments);
        args.unshift(TAG, TAG_STYLE);
        try { console.warn.apply(console, args); } catch (e) { /* noop */ }
    }

    /* ждем PseudoServer (загружается перед нами) */
    var tries = 0;
    (function boot() {
        if (window.PseudoServer) { start(); return; }
        if (++tries > 200) { warn('PseudoServer не найден — сюжетный режим не активирован'); return; }
        setTimeout(boot, 50);
    })();

    function start() {
        var PS = window.PseudoServer;
        log('инициализация поверх PseudoServer v' + PS.version);

        /* ==================================================================
         * СОСТОЯНИЕ СЮЖЕТА (свой неймспейс localStorage)
         * ================================================================== */
        var slot = (window.AppVars && window.AppVars.user) || 'kuchka_local';
        var LS_PREFIX = 'kuchka_story_v1_' + slot + '_';

        function lsGet(key, def) {
            try {
                var raw = localStorage.getItem(LS_PREFIX + key);
                return raw ? JSON.parse(raw) : def;
            } catch (e) { return def; }
        }
        function lsSet(key, val) {
            try { localStorage.setItem(LS_PREFIX + key, JSON.stringify(val)); }
            catch (e) { warn('localStorage write failed:', e && e.message); }
        }

        var plot = lsGet('state', { unlockedNo: 1, record: {}, claimed: {}, fighted: [], records: [] });
        function ensureState() {
            if (!plot || typeof plot !== 'object') plot = {};
            if (!plot.unlockedNo) plot.unlockedNo = 1;
            if (!plot.record) plot.record = {};
            if (!plot.claimed) plot.claimed = {};
            if (!plot.fighted) plot.fighted = [];
            if (!plot.records) plot.records = [];
            return plot;
        }
        ensureState();
        function persist() { lsSet('state', plot); }

        /* ==================================================================
         * КОНСТАНТЫ ПРОТОКОЛА СЮЖЕТА
         * ================================================================== */
        var PLOT_THEMEACT = 136;      // номер темы активности
        var PLOT_ACT_TYPE = 136;      // act_type сюжета героев
        var PLOT_ACTSUB = 1;          // actsub_type
        var PLOT_TAB_NO = 1;          // tab_no
        var PLOT_BATTLE_BASE = 71000; // база fid сюжетных боёв
        var PLOT_BATTLE_TYPE = 71;    // боевой тип сюжета (PlotFightView/Result)
        var PLOT_WAY_NO = 136;        // Conf.ItemWayData[136] -> кнопка промо-окна
        var PLOT_BEFORE_BASE = 600000; // plot_no диалогов "до боя"
        var PLOT_AFTER_BASE = 620000;  // plot_no диалогов "после боя"

        /** Персонажи сюжетных глав (heroNo из Conf.HeroData, ключ = src_chapter) */
        var PLOT_CHARS = {
            '108': 3001,  // Клара
            '109': 6005,  // Оракул (Сумер. лес / Оракул)
            '110': 1004,  // Силаф
            '111': 3017,  // Албейл (Исток энергии)
            '112': 6005,  // Эльф. земли
            '118': 1009,  // Заб. руины
            '605': 1009   // Хэйла
        };

        /* ==================================================================
         * УТИЛИТЫ ПАКЕТОВ (форматы v1.4)
         * ================================================================== */
        function getProto(msgId) {
            try {
                if (window.ProtoDict && window.ProtoDict.getProto) return window.ProtoDict.getProto(msgId);
            } catch (e) { /* noop */ }
            return null;
        }
        function decodeReq(msgId, payload) {
            var p = getProto(msgId);
            if (p && p.request) {
                try { return p.request.decode(payload); } catch (e) { return {}; }
            }
            return {};
        }
        function packetResponse(msgId, bytes) {
            var buf = new Uint8Array(4 + bytes.length);
            buf[0] = (msgId >> 8) & 0xff; buf[1] = msgId & 0xff;
            buf[2] = 0; buf[3] = 0;
            buf.set(bytes, 4);
            return buf.buffer;
        }
        function packetPush(msgId, bytes) {
            var buf = new Uint8Array(2 + bytes.length);
            buf[0] = (msgId >> 8) & 0xff; buf[1] = msgId & 0xff;
            buf.set(bytes, 2);
            return buf.buffer;
        }
        function encResp(msgId, obj) {
            var p = getProto(msgId);
            if (!p || !p.response) throw new Error('no proto for ' + msgId);
            var msg = new p.response();
            if (obj) for (var k in obj) if (obj[k] !== undefined) msg[k] = obj[k];
            return p.response.encode(msg).finish();
        }

        /** Отправка ответа/пуша клиенту через сокет */
        function deliver(sock, msgId, obj, isPush) {
            var bytes = encResp(msgId, obj);
            sock._deliver(isPush ? packetPush(msgId, bytes) : packetResponse(msgId, bytes));
        }

        /* ==================================================================
         * КОНФИГ СЮЖЕТА (из Conf, кэш)
         *  ВАЖНО (по логике клиента): chapter_id — это ПОЗИЦИЯ главы в списке
         *  (1..N: клиент делает chapter_info[chapter_id-1], ищет ресурсы
         *  plot_chapter_nameN), pass_no — ГЛОБАЛЬНЫЙ сквозной номер уровня,
         *  pass_id — номер уровня внутри главы, unlock — день разблокировки
         *  (сравнивается с day_no). Оригинальные номера PlotPassData (108…)
         *  сохраняются в src_chapter для выборки персонажей.
         * ================================================================== */
        function plotCfg() {
            if (plotCfg._cache) return plotCfg._cache;
            var chapters = [], flat = [], battleSeq = 0;
            try {
                var pd = (window.Conf && window.Conf.PlotPassData) || {};
                var chOrder = ['108', '109', '110', '111', '112', '118', '605'].filter(function (c) { return pd[c]; });
                chOrder.forEach(function (chId, posIdx) {
                    var passes = pd[chId];
                    var passIds = Object.keys(passes).sort();
                    if (!passIds.length) return;
                    var first = passes[passIds[0]];
                    var seqChapter = posIdx + 1; // chapter_id = позиция 1..N
                    var passInfos = [];
                    passIds.forEach(function (pid, pi) {
                        var p = passes[pid];
                        var seq = flat.length + 1; // глобальный pass_no
                        var info = {
                            chapter_id: seqChapter,
                            src_chapter: +chId,
                            pass_id: pi + 1,
                            pass_no: seq,
                            reward_no: p.RewardNo || 0,
                            battle_no: PLOT_BATTLE_BASE + (++battleSeq),
                            desc: p.Entrust || '',
                            before_plot_no: PLOT_BEFORE_BASE + seq,
                            fight_plot_no: 0,
                            after_plot_no: PLOT_AFTER_BASE + seq,
                            pass_name: p.PassName || '',
                            pass_desc: p.Entrust || ''
                        };
                        passInfos.push(info);
                        flat.push(info);
                    });
                    chapters.push({
                        chapter_id: seqChapter,
                        src_chapter: +chId,
                        unlock: 1, // день разблокировки (day_no=1 — открыто сразу)
                        pass_info: passInfos,
                        chapter_reward_no: 0,
                        chapter_desc: first.HeadChapterName || '',
                        chapter_name: first.ChapterName || ('Глава ' + seqChapter)
                    });
                });
            } catch (e) { warn('plotCfg build failed:', e && e.message); }
            plotCfg._cache = { chapters: chapters, flat: flat };
            log('сюжет собран: глав ' + chapters.length + ', уровней ' + flat.length);
            return plotCfg._cache;
        }

        /** Пул врагов для сюжетных боёв: лёгкие реальные составы из BattleData */
        function plotEnemyPool() {
            if (plotEnemyPool._cache) return plotEnemyPool._cache;
            var pool = [];
            try {
                var bd = (window.Conf && window.Conf.BattleData) || {};
                var keys = Object.keys(bd).map(Number).sort(function (a, b) { return a - b; });
                for (var i = 0; i < keys.length && pool.length < 16; i++) {
                    var entry = bd[String(keys[i])];
                    var mons = entry && entry.MonsterPosInfos;
                    if (mons && mons.length && mons.length <= 4 && mons[0].MonsterNo) pool.push(mons);
                }
            } catch (e) { warn('plotEnemyPool failed:', e && e.message); }
            if (!pool.length) pool = [[{ MonsterNo: 200201, Pos: 1, Grade: 2, FGrade: 1, Rare: 1 }]];
            plotEnemyPool._cache = pool;
            return pool;
        }

        function plotPassMonsters(pass) {
            var pool = plotEnemyPool();
            if (!pass) return pool[0].slice();
            var idx = (pass.pass_no - 1) % pool.length;
            var mons = pool[idx].slice();
            // мягкая прогрессия: +2 уровня за каждый круг пула
            var round = Math.floor((pass.pass_no - 1) / pool.length);
            if (round > 0) {
                mons = mons.map(function (m) {
                    var c = {};
                    for (var k in m) c[k] = m[k];
                    c.Grade = (c.Grade || 1) + round * 2;
                    return c;
                });
            }
            return mons;
        }

        function isPlotFid(fid) {
            var n = parseInt(fid, 10);
            return n >= PLOT_BATTLE_BASE && n < PLOT_BATTLE_BASE + 10000;
        }
        function plotPassByBattleFid(fid) {
            var flat = plotCfg().flat;
            for (var i = 0; i < flat.length; i++) if (String(flat[i].battle_no) === String(fid)) return flat[i];
            return null;
        }
        function plotPassByNo(passNo) { return plotCfg().flat[passNo - 1] || null; }
        function plotChapterOfPass(passNo) {
            var cfg = plotCfg();
            for (var i = 0; i < cfg.chapters.length; i++) {
                var ch = cfg.chapters[i];
                for (var j = 0; j < ch.pass_info.length; j++) {
                    if (ch.pass_info[j].pass_no === passNo) return ch;
                }
            }
            return null;
        }

        /* ==================================================================
         * ПРОГРЕСС СЮЖЕТА
         * ================================================================== */
        function isPassDone(passNo) {
            ensureState();
            var rec = plot.record[String(passNo)] || [];
            var pass = plotPassByNo(passNo);
            if (!pass) return false;
            if (plot.fighted.indexOf(passNo) >= 0) return true;
            if (pass.after_plot_no && rec.indexOf(pass.after_plot_no) >= 0) return true;
            return false;
        }
        function markPlotDone(passNo, plotNo) {
            if (!passNo) return;
            ensureState();
            var key = String(passNo);
            if (!plot.record[key]) plot.record[key] = [];
            if (plotNo && plot.record[key].indexOf(+plotNo) < 0) plot.record[key].push(+plotNo);
            persist();
        }
        function markFighted(passNo) {
            ensureState();
            if (plot.fighted.indexOf(+passNo) < 0) plot.fighted.push(+passNo);
            persist();
        }
        function doneCount() {
            var flat = plotCfg().flat, n = 0;
            flat.forEach(function (p) { if (isPassDone(p.pass_no)) n++; });
            return n;
        }
        function plotProgress() {
            var cfg = plotCfg();
            ensureState();
            var maxDone = 0;
            for (var i = 0; i < cfg.flat.length; i++) {
                if (isPassDone(cfg.flat[i].pass_no)) maxDone = Math.max(maxDone, cfg.flat[i].pass_no);
            }
            var newPassNo = Math.max(plot.unlockedNo, Math.min(maxDone + 1, cfg.flat.length));
            var next = cfg.flat[newPassNo - 1] || cfg.flat[cfg.flat.length - 1];
            return {
                new_pass_no: newPassNo,
                new_chap_id: next ? next.chapter_id : 1, // позиция главы (1..N)
                new_pass_id: next ? next.pass_id : 1     // номер уровня в главе
            };
        }

        /* ==================================================================
         * ДИАЛОГИ СЮЖЕТА (персонажи из HeroData)
         * ================================================================== */
        function plotCharacter(srcChapter) {
            var heroNo = PLOT_CHARS[String(srcChapter)] || 201;
            var md = (window.Conf.HeroData || {})[String(heroNo)] || {};
            return {
                heroNo: heroNo,
                name: md.Name || 'Рассказчик',
                paint: String(md.Paint || md.Modle || heroNo)
            };
        }

        function plotDialogue(plotNo, passNo) {
            var pass = plotPassByNo(passNo) || plotPassByBattleFid(String(plotNo));
            var srcCh = pass ? pass.src_chapter : 0;
            var ch = plotChapterOfPass(passNo);
            var chr = plotCharacter(srcCh);
            var heroStory = '';
            try {
                var hs = (window.Conf.HeroStoryData || {})[String(chr.heroNo)];
                if (hs && hs.Desc) {
                    heroStory = String(hs.Desc).trim().split('\n')
                        .filter(function (s) { return s.trim(); })[0] || '';
                }
            } catch (e) { /* noop */ }

            var isAfter = plotNo >= PLOT_AFTER_BASE;
            var lines = [], idSeq = 1;
            function add(post, name, paint, talk) {
                lines.push({ id: idSeq++, post: post, name: name, paint: paint, talk: talk });
            }
            if (isAfter) {
                var rewName = 'награда';
                try {
                    var rd = pass && pass.reward_no && (window.Conf.RewardData || {})[String(pass.reward_no)];
                    if (rd && rd[0] && rd[0][0] && rd[0][0].ItemNo) {
                        var it = (window.Conf.ItemData || {})[String(rd[0][0].ItemNo)];
                        if (it && it.Name) rewName = it.Name;
                    }
                } catch (e) { /* noop */ }
                add(1, chr.name, chr.paint, 'Путь пройден. ' + ((ch && ch.chapter_name) ? '«' + ch.chapter_name + '» ' : '') + 'запомнит эту победу.');
                add(2, 'Рассказчик', chr.paint, 'Получено: ' + rewName + '. Впереди новые испытания.');
            } else {
                var entrust = (pass && pass.desc) || (ch && ch.chapter_desc) || '';
                add(1, chr.name, chr.paint, entrust ? ('Задание: ' + entrust + '. Не подведи меня.') : 'Враги рядом. Будь начеку.');
                if (heroStory) add(2, 'Рассказчик', chr.paint, heroStory);
                add(1, chr.name, chr.paint, 'К бою! Покажи, на что способен.');
            }
            return lines;
        }

        /* ==================================================================
         * СБОРКА ВОИНОВ (свой/враг)
         * ================================================================== */
        function ownWarriors(Cls, withAttr) {
            var heroes = (PS.state.heroes || []).slice(0, 5);
            return heroes.map(function (h, i) {
                var w = new Cls();
                w.hero_id = String(h.id);
                w.pos = i + 1;
                if (withAttr) {
                    var names = window.PROP_NAME || ['MaxHp', 'Ack', 'Def'];
                    var rare = h.rare || 1;
                    var vals = { MaxHp: 4000 + rare * 1000, Ack: 600 + rare * 200, Def: 100 + rare * 50, AckSp: 1, MoveSp: 200 };
                    w.i_attr = names.map(function (n) {
                        var it = new window.battle.Battle_attr_int_enc();
                        it.key = n; it.value = vals[n] || 0; it.encvalue = 0;
                        return it;
                    });
                }
                return w;
            });
        }

        function gradeFactor(w, T) {
            if (w === 0 || w === 1) {
                return 2 * Math.pow(10, -9) * Math.pow(T, 4) - 8 * Math.pow(10, -6) * Math.pow(T, 3) + 0.016 * T * T - 0.3761 * T + 3;
            }
            if (w === 2) return Math.min(15 * T, 12000);
            if (w === 14 || w === 15) return 1e4;
            return 0;
        }
        function monsterAttrList(monsterNo, grade) {
            var names = window.PROP_NAME || ['MaxHp', 'Ack', 'Def'];
            var base = (window.Conf.MonsterAttrData || {})[String(monsterNo)] || {};
            return names.map(function (n, w) {
                var it = new window.battle.Battle_attr_int_enc();
                it.key = n;
                it.value = Math.floor((base[n] || 0) * gradeFactor(w, grade || 1) * 1e-4);
                it.encvalue = 0;
                return it;
            });
        }
        function enemyWarriors(mons, Cls) {
            return (mons || []).map(function (m, i) {
                var w = new Cls();
                var no = m.MonsterNo || m.HeroNo || 0;
                var md = (window.Conf.MonsterData || {})[String(no)] || {};
                w.no = no;
                w.enemy_id = 'm_' + no + '_' + i;
                w.pos = m.Pos || (i + 1);
                w.name = md.Name || '';
                w.rare = m.Rare || 1;
                w.grade = m.Grade || 1;
                w.fgrade = m.FGrade || m.Grade || 1;
                w.modle = String(md.Modle || '');
                w.camp = md.Camp || 2;
                w.career = md.Career || 1;
                if (w.ragekill !== undefined) w.ragekill = md.RageKill || 0;
                if (w.max_rage !== undefined) w.max_rage = md.MaxRage || 0;
                if (w.exlusive_grade !== undefined) w.exlusive_grade = 0;
                if (w.score !== undefined) w.score = 1000;
                w.i_attr = monsterAttrList(no, m.Grade || 1);
                return w;
            });
        }

        function buildS2cStart(fid) {
            var r = new (getProto(1067).response)();
            var pass = plotPassByBattleFid(fid);
            r.fid = String(fid);
            r.battle_type = PLOT_BATTLE_TYPE;
            r.time = 0;
            r.is_losecheck = 0;
            r.owarlist = ownWarriors(window.battle.Battle_ownside_warrior_enc, true);
            r.ohplist = (PS.state.heroes || []).slice(0, 5).map(function (h) {
                var hp = new window.battle.Battle_ownside_hp();
                hp.hero_id = String(h.id);
                hp.hp = 4000 + (h.rare || 1) * 1000;
                return hp;
            });
            r.oragelist = (PS.state.heroes || []).slice(0, 5).map(function (h) {
                var rg = new window.battle.Battle_ownside_rage();
                rg.hero_id = String(h.id);
                rg.rage = 0;
                return rg;
            });
            r.ewarlist = enemyWarriors(plotPassMonsters(pass), window.battle.Battle_enemy_warrior);
            return r;
        }

        /* ==================================================================
         * ХЭНДЛЕРЫ СЮЖЕТНЫХ СООБЩЕНИЙ
         * ================================================================== */
        function hMainCfg(sock) {
            var TabCfg = window.themeactivity && window.themeactivity.Themeact_tabcfg;
            var ItemWay = window.themeactivity && window.themeactivity.Themeact_main_itemway;
            var p = getProto(914);
            if (p && p.response) {
                var r = new p.response();
                r.ThemeActNo = PLOT_THEMEACT; r.ThemeActDate = ''; r.ThemeBtn = '';
                r.ThemeTabImg = ''; r.ThemeActForDay = 0; r.d_hero_plot = 1;
                if (TabCfg) {
                    var t = new TabCfg();
                    t.TabNo = PLOT_TAB_NO; t.TabSortNo = 1; t.ActBtnNo = 0; t.NotShowTab = 0;
                    r.tcfg = [t];
                }
                if (ItemWay) {
                    var w = new ItemWay();
                    w.id = PLOT_THEMEACT; w.actType = PLOT_ACT_TYPE; w.subType = PLOT_ACTSUB;
                    r.iway = [w];
                }
                sock._deliver(packetResponse(914, p.response.encode(r).finish()));
                log('914: конфиг темы ' + PLOT_THEMEACT + ' отдан');
            }
        }

        function hViewCfg(sock) {
            var KindCls = window.themeactivity && window.themeactivity.Themeact_kindlist;
            var IdCls = window.themeactivity && window.themeactivity.Themeact_idlist;
            var p = getProto(915);
            if (p && p.response && KindCls && IdCls) {
                var r = new p.response();
                var item = new IdCls();
                item.Id = PLOT_ACTSUB;
                item.Effective = 0;
                item.Name = 'Сюжет героев';
                item.RedTipsNo = [];
                item.PackIcon = '';
                item.ClassName = 'PlotMainView';
                item.Param = [1, 290, 160, 160]; // Param[0]=1 -> игра открывает PlotActView1 (промо-окно сюжета)
                item.Special = 0;
                item.HelpId = 0;
                item.MoneyBar = [];
                item.ActDesc = 'Истории героев Эйлина';
                item.ActImg = '';
                item.ActBg = '';
                item.NoShow = 0;
                var kind = new KindCls();
                kind.Kind = PLOT_ACT_TYPE;
                kind.ilist = [item];
                r.klist = [kind];
                sock._deliver(packetResponse(915, p.response.encode(r).finish()));
                log('915: viewcfg отдан (вкладка PlotMainView)');
            }
        }

        function buildChapterInfos() {
            var ChapterCls = window.themeactivity && window.themeactivity.ChapterInfo;
            var PassCls = window.themeactivity && window.themeactivity.PassInfo;
            var cfg = plotCfg();
            if (!ChapterCls || !PassCls) return [];
            return cfg.chapters.map(function (ch) {
                var c = new ChapterCls();
                c.chapter_id = ch.chapter_id;
                c.unlock = ch.unlock;
                c.chapter_reward_no = ch.chapter_reward_no;
                c.chapter_desc = ch.chapter_desc;
                c.chapter_name = ch.chapter_name;
                c.pass_info = ch.pass_info.map(function (pi) {
                    var x = new PassCls();
                    x.pass_id = pi.pass_id;
                    x.pass_no = pi.pass_no;
                    x.reward_no = pi.reward_no;
                    x.battle_no = pi.battle_no;
                    x.desc = pi.desc;
                    x.before_plot_no = pi.before_plot_no;
                    x.fight_plot_no = pi.fight_plot_no;
                    x.after_plot_no = pi.after_plot_no;
                    x.ran_hero_nos = [];
                    x.fix_ran_hero_id = [];
                    x.pos = [];
                    x.pass_name = pi.pass_name;
                    x.pass_desc = pi.pass_desc;
                    x.hero_core = 0;
                    return x;
                });
                return c;
            });
        }

        function hMainUI(sock, tabNo) {
            var PlotRecCls = window.themeactivity && window.themeactivity.PlotRecord;
            var prog = plotProgress();
            ensureState();
            var p = getProto(1462);
            if (!p || !p.response) return;
            var resp = new p.response();
            resp.tab_no = tabNo || PLOT_TAB_NO;
            resp.act_type = PLOT_ACT_TYPE;
            resp.actsub_type = PLOT_ACTSUB;
            resp.act_lefttime = 90 * 86400;
            resp.act_starttime = Math.floor(Date.now() / 1000) - 86400;
            resp.day_no = 1;
            resp.new_pass_no = prog.new_pass_no;
            resp.new_chap_id = prog.new_chap_id;
            resp.new_pass_id = prog.new_pass_id;
            resp.plot_map_width = 5;
            resp.plot_get_way_no = PLOT_WAY_NO;
            resp.is_get_all_reward = false;
            resp.curr_reward_chap_no = 0;
            resp.chapter_info = buildChapterInfos();
            if (PlotRecCls) {
                resp.plot_record = Object.keys(plot.record).map(function (passNo) {
                    var rec = new PlotRecCls();
                    rec.pass_no = +passNo;
                    rec.record = plot.record[passNo] || [];
                    return rec;
                });
            }
            resp.fighted = plot.fighted.slice();
            sock._deliver(packetResponse(1462, p.response.encode(resp).finish()));
            log('1462: mainui — глав ' + (resp.chapter_info ? resp.chapter_info.length : 0) +
                ', new_pass_no=' + prog.new_pass_no + ', new_chap_id=' + prog.new_chap_id +
                ', пройдено ' + doneCount());
        }

        function hPlay(sock, req) {
            var PlotInfo = window.themeactivity && window.themeactivity.PlotInfo;
            var p = getProto(1463);
            if (!p || !p.response) return;
            var r = new p.response();
            var plotNo = +((req && req.plot_no) || 0);
            var passNo = +((req && req.pass_no) || 0);
            if (PlotInfo) {
                r.plot_info = plotDialogue(plotNo, passNo).map(function (ln) {
                    var it = new PlotInfo();
                    it.talk_id = ln.id;
                    it.talk = ln.talk;
                    it.post = ln.post;
                    it.paint = ln.paint;
                    it.name = ln.name;
                    it.bg_photo_id = 1001;
                    it.usePPos = 0; it.ppx = 0; it.pvcy = 0;
                    it.useDPos = 0; it.dvcy = 0;
                    return it;
                });
            }
            sock._deliver(packetResponse(1463, p.response.encode(r).finish()));
            log('1463: диалог plot_no=' + plotNo + ' pass_no=' + passNo +
                ' (реплик ' + (r.plot_info ? r.plot_info.length : 0) + ')');
        }

        function hFinishPlay(sock, req) {
            var passNo = +((req && req.pass_no) || 0);
            var plotNo = +((req && req.plot_no) || 0);
            markPlotDone(passNo, plotNo);
            deliver(sock, 1461, { is_success: true });
            log('1461: диалог завершён pass_no=' + passNo + ' plot_no=' + plotNo);
        }

        function hBattleDisplay(sock, req) {
            var passNo = +((req && req.pass_no) || 0);
            var pass = plotPassByNo(passNo);
            var fid = pass ? String(pass.battle_no) : String(PLOT_BATTLE_BASE + 1);
            var mons = plotPassMonsters(pass);
            deliver(sock, 1486, {
                fid: fid,
                battle_type: PLOT_BATTLE_TYPE,
                owarlist: ownWarriors(window.battle.Battle_ownside_warrior, false),
                ewarlist: enemyWarriors(mons, window.battle.Battle_display_enemy_warrior)
            });
            log('1486: предпросмотр боя сюжета pass_no=' + passNo + ' fid=' + fid +
                ', врагов ' + (mons ? mons.length : 0));
        }

        function hBattleRecord(sock) {
            var BRec = window.themeactivity && window.themeactivity.BattleRecord;
            var p = getProto(1487);
            if (!p || !p.response) return;
            var r = new p.response();
            ensureState();
            if (BRec) {
                r.battle_record = plot.records.slice(-30).map(function (rec) {
                    var b = new BRec();
                    b.chapter_no = rec.chapter_no || 0;
                    b.pass_id = rec.pass_id || 0;
                    b.chapter_name = rec.chapter_name || '';
                    b.fid = rec.fid || '';
                    b.status = rec.status || 0;
                    b.sys_mercenary = rec.sys_mercenary || 0;
                    return b;
                });
            }
            sock._deliver(packetResponse(1487, p.response.encode(r).finish()));
            log('1487: записи боёв — ' + (r.battle_record ? r.battle_record.length : 0));
        }

        function hChapReward(sock, req) {
            var chId = +((req && req.chapter_id) || 0);
            ensureState();
            plot.claimed[chId] = 1;
            persist();
            deliver(sock, 1485, {
                chapter_id: chId,
                is_get_all_reward: true,
                curr_reward_chap_no: chId,
                act_type: PLOT_ACT_TYPE,
                actsub_type: PLOT_ACTSUB
            });
            log('1485: награда главы ' + chId);
        }

        function hChapRewardUI(sock) {
            var cfg = plotCfg();
            ensureState();
            deliver(sock, 1496, {
                chap_reward_list: cfg.chapters.map(function (ch) {
                    return plot.claimed[ch.chapter_id] ? 1 : 0;
                })
            });
            log('1496: состояния наград глав');
        }

        /** 103 confirmstart с сюжетным fid: пустой ответ + ПУШ 104 */
        function hConfirmStart(sock, fid) {
            deliver(sock, 103, {});
            setTimeout(function () {
                try {
                    var start = buildS2cStart(fid);
                    deliver(sock, 104, start, true);
                    log('пуш 104: старт СЮЖЕТНОГО боя ' + fid + ', врагов ' + (start.ewarlist ? start.ewarlist.length : 0));
                } catch (e) { warn('push 104 failed:', e && e.message); }
            }, 8);
        }

        /** 102 finish с сюжетным fid: итог + награды + ПУШ 1489 */
        function hPlotFinish(sock, req) {
            var fid = String((req && req.fid) || '');
            var result = (req && req.result) || 0;
            var pass = plotPassByBattleFid(fid);
            log('итог СЮЖЕТНОГО боя ' + fid + ': result=' + result +
                (pass ? ' (pass_no=' + pass.pass_no + ')' : ''));

            var rinfo = null;
            if (result === 1 && pass) {
                markPlotDone(pass.pass_no, pass.after_plot_no);
                markFighted(pass.pass_no);
                ensureState();
                var chCfg = plotChapterOfPass(pass.pass_no);
                plot.records.push({
                    chapter_no: chCfg ? chCfg.chapter_id : 0,
                    pass_id: pass.pass_id,
                    chapter_name: chCfg ? chCfg.chapter_name : '',
                    fid: fid,
                    status: 1,
                    sys_mercenary: 0,
                    ts: Date.now()
                });
                if (plot.records.length > 60) plot.records.splice(0, plot.records.length - 60);
                persist();

                // награды уровня (RewardNo из PlotPassData)
                try {
                    var rewards = [];
                    var rd = pass.reward_no && (window.Conf.RewardData || {})[String(pass.reward_no)];
                    if (rd) {
                        rd.forEach(function (group) {
                            var g = group && group[0];
                            if (!g) return;
                            var item = new window.reward.OneRewardInfo();
                            if (g.RewardTag) { item.tagtype = g.RewardTag; item.count = g.AmountMin || 0; }
                            else if (g.ItemNo) { item.tagtype = 'item'; item.no = g.ItemNo; item.count = g.AmountMin || 0; }
                            else return;
                            rewards.push(item);
                        });
                    }
                    if (rewards.length) rinfo = rewards;
                } catch (e) { warn('plot rinfo failed:', e && e.message); }
            }

            var p = getProto(102);
            if (p && p.response) {
                var r = new p.response();
                r.fid = fid;
                r.result = result;
                if (rinfo) r.rinfo = rinfo;
                sock._deliver(packetResponse(102, p.response.encode(r).finish()));
            }

            if (result === 1) {
                setTimeout(function () {
                    try {
                        var prog = plotProgress();
                        deliver(sock, 1489, {
                            new_pass_no: prog.new_pass_no,
                            new_chap_id: prog.new_chap_id,
                            new_pass_id: prog.new_pass_id,
                            act_type: PLOT_ACT_TYPE,
                            actsub_type: PLOT_ACTSUB
                        }, true);
                        log('пуш 1489: new_pass_no=' + prog.new_pass_no +
                            ' new_chap_id=' + prog.new_chap_id);
                    } catch (e) { warn('push 1489 failed:', e && e.message); }
                }, 10);
            }
        }

        /** Пуш 802 (тема) + 1488 (активность сюжета) */
        function pushThemeActivity(sock) {
            try {
                var TabInfo = window.themeactivity && window.themeactivity.Tab_info;
                var p802 = getProto(802);
                if (p802 && p802.response) {
                    var t = new p802.response();
                    t.themeact_no = PLOT_THEMEACT;
                    if (TabInfo) {
                        var ti = new TabInfo();
                        ti.tab_no = PLOT_TAB_NO;
                        ti.act_type = PLOT_ACT_TYPE;
                        ti.actsub_type = PLOT_ACTSUB;
                        t.tinfo = [ti];
                    }
                    t.scene_type = 0;
                    sock._deliver(packetPush(802, p802.response.encode(t).finish()));
                    log('пуш 802: тема ' + PLOT_THEMEACT);
                }
            } catch (e) { warn('push 802 failed:', e && e.message); }
            setTimeout(function () {
                try {
                    deliver(sock, 1488, {
                        act_type: PLOT_ACT_TYPE,
                        actsub_type: PLOT_ACTSUB,
                        plot_get_way_no: PLOT_WAY_NO, // Conf.ItemWayData[136].Id == iway id — кнопка промо-окна ведёт в сюжет
                        hero_no: 0,
                        act_endtime: Math.floor(Date.now() / 1000) + 90 * 86400
                    }, true);
                    log('пуш 1488: сюжетная активность открыта');
                } catch (e) { warn('push 1488 failed:', e && e.message); }
            }, 12);
        }

        /* ==================================================================
         * ПЕРЕХВАТ WebSocket
         * ================================================================== */
        var PS_WS = window.WebSocket;   // конструктор PseudoWebSocket из v1.4
        var STORY_MSGS = { 914: 1, 915: 1, 1461: 1, 1462: 1, 1463: 1, 1485: 1, 1486: 1, 1487: 1, 1496: 1 };

        window.WebSocket = function (url, protocols) {
            var sock = new PS_WS(url, protocols);
            var origSend = sock.send.bind(sock);
            sock.send = function (data) {
                if (sock.readyState !== 1) return;
                try {
                    var dv = new DataView(data);
                    if (dv.byteLength < 8) return origSend(data);
                    var msgId = dv.getUint16(0, false);
                    var payload = new Uint8Array(data, 8, dv.byteLength - 8);

                    // ждём ProtoDict (v1.4 тоже откладывает обработку)
                    if (!window.ProtoDict) {
                        setTimeout(function () { try { sock.send(data); } catch (e) { warn(e && e.message); } }, 120);
                        return;
                    }

                    // 5: верификация гейтвея — штатно + наши пуши активности
                    if (msgId === 5) {
                        origSend(data);
                        setTimeout(function () { pushThemeActivity(sock); }, 20);
                        return;
                    }

                    // 103 confirmstart: сюжетный fid — наша ветка, иначе v1.4
                    if (msgId === 103) {
                        var req103 = decodeReq(103, payload);
                        var fid = req103 && req103.fid ? String(req103.fid) : '';
                        if (fid && isPlotFid(fid)) return hConfirmStart(sock, fid);
                        return origSend(data);
                    }

                    // 102 finish: сюжетный fid — наша ветка, иначе v1.4
                    if (msgId === 102) {
                        var req102 = decodeReq(102, payload);
                        var fid2 = req102 && req102.fid !== undefined ? String(req102.fid) : '';
                        if (fid2 && isPlotFid(fid2)) return hPlotFinish(sock, req102);
                        return origSend(data);
                    }

                    // сюжетные сообщения
                    if (STORY_MSGS[msgId]) {
                        var req = decodeReq(msgId, payload);
                        switch (msgId) {
                            case 914: return hMainCfg(sock);
                            case 915: return hViewCfg(sock);
                            case 1461: return hFinishPlay(sock, req);
                            case 1462: return hMainUI(sock, req && req.tab_no);
                            case 1463: return hPlay(sock, req);
                            case 1485: return hChapReward(sock, req);
                            case 1486: return hBattleDisplay(sock, req);
                            case 1487: return hBattleRecord(sock);
                            case 1496: return hChapRewardUI(sock);
                        }
                        return;
                    }

                    // остальное — как обычно
                    return origSend(data);
                } catch (e) {
                    warn('перехват не удался, передаём в v1.4:', e && e.message);
                    try { return origSend(data); } catch (e2) { warn(e2 && e2.message); }
                }
            };
            return sock;
        };
        window.WebSocket.prototype = PS_WS.prototype;

        /* ==================================================================
         * ОТКРЫТИЕ СЮЖЕТНОГО ОКНА В КЛИЕНТЕ
         *  ThemeActivityView.funcId = 1150 (требует 20 уровень в ActivateData).
         *  Vopen молча не открывает окно, пока funcId-блокировка активна, поэтому
         *  временно обнуляем funcId на время вызова (админ-обход для отладки).
         * ================================================================== */
        function openStoryMode() {
            try {
                var ViewCls = window.egret && egret.getDefinitionByName('ThemeActivityView');
                if (!ViewCls || !window.Vopen) { warn('openStoryMode: ThemeActivityView/Vopen недоступны'); return false; }
                var saved = ViewCls.funcId;
                try { ViewCls.funcId = 0; } catch (e) { /* noop */ }
                var result;
                try { result = Vopen(ViewCls, PLOT_ACT_TYPE, PLOT_ACTSUB); }
                finally { try { ViewCls.funcId = saved; } catch (e) { /* noop */ } }
                return !!result;
            } catch (e) { warn('openStoryMode failed:', e && e.message); return false; }
        }

        /* ==================================================================
         * API ДЛЯ ДЕБАГ-АДМИНКИ (window.PseudoServer.plot)
         * ================================================================== */
        PS.plot = {
            cfg: plotCfg,
            progress: plotProgress,
            doneCount: doneCount,
            reset: function () {
                plot = { unlockedNo: 1, record: {}, claimed: {}, fighted: [], records: [] };
                persist();
                log('прогресс сюжета сброшен');
            },
            unlockAll: function () {
                ensureState();
                plot.unlockedNo = plotCfg().flat.length + 1;
                persist();
                log('все уровни сюжета открыты');
            },
            completeAll: function () {
                ensureState();
                plotCfg().flat.forEach(function (p) {
                    markPlotDone(p.pass_no, p.after_plot_no);
                    markFighted(p.pass_no);
                });
                plot.unlockedNo = plotCfg().flat.length + 1;
                persist();
                log('все уровни сюжета пройдены');
            }
        };
        PS.openStoryMode = openStoryMode;

        persist();
        log('готов. Сюжет: act_type=' + PLOT_ACT_TYPE + ', бои fid ' + PLOT_BATTLE_BASE + '+, вкладка ' + PLOT_TAB_NO);
    }
})();
