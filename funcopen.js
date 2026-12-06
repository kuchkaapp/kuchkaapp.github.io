/**
 * ============================================================================
 *  KUCHKA FUNCOPEN v1.0 — разблокировка функций (вкладки нижней панели)
 * ============================================================================
 *  Работает поверх PseudoServer v1.4 + StoryServer v1.2 (третий слой
 *  перехвата WebSocket, грузится после них через manifest.json).
 *
 *  ПРОБЛЕМА: клиент держит ActivateModel.openFuncMap и заполняет его ТОЛЬКО
 *  из пуша 213 (role.S2c_FuncOpen_List {func_no:[...]}), который v1.4 не
 *  отправлял. Кнопки нижней панели MainBottomNavBar привязаны к funcId и
 *  блокируются: btn.enabled = ActivateUtils.checkIdAndTip(btn.value):
 *      Город 1152 (ур.3), Герои 1001, Рюкзак 1002, Битва 1004,
 *      Опыт 1113 (ур.15), Арена 1041 (ур.20), Союз 1079 (ур.21).
 *  Без пуша 213 ВСЕ вкладки не открываются («выдал уровень, а не открываются»).
 *
 *  РЕШЕНИЕ:
 *    1) пуш 213 после логина (шаги 5/191) — список функций из Conf.ActivateData
 *       по уровню игрока, VIP, дню сервера и прогрессу кампании (вкл. OrCondition);
 *    2) победа в кампании (102): опыт 'exp' из RewardData уровня -> Conf
 *       .RoleUpGradeData -> пуш 3 (атрибуты Exp/Grade/ExpMax/ресурсы) +
 *       пуш 213 (новые функции) + пуш 459 (role.S2c_UpReward — окно уровня);
 *    3) вотчер раз в 2.5с: если список изменился (в т.ч. уровень выдала
 *       дебаг-админка правкой localStorage) — авто-пуш обновления, вкладки
 *       открываются без перезахода;
 *    4) API: PseudoServer.refreshFuncOpen() / PseudoServer.unlockedFuncs().
 *    5) автовход: AppVars.isH5SDK=1 — LoginScene сразу вызывает
 *       LoginCtrl.login() (без кнопки «Играть»), новая роль — окно создания.
 *
 *  Совместимость: если PseudoServer >= v1.5 (funcopen внутри), слой отключает
 *  собственные обработку 102 и пуши — дубли исключены проверкой версии.
 * ============================================================================
 */
(function () {
    'use strict';

    var VERSION = '1.0';
    var TAG = '%c[FuncOpen]';
    var TAG_STYLE = 'color:#b07207;font-weight:bold';
    var VERBOSE = false;

    function log() {
        var a = Array.prototype.slice.call(arguments);
        a.unshift(TAG + ' v' + VERSION, TAG_STYLE);
        try { console.log.apply(console, a); } catch (e) { /* noop */ }
    }
    function warn() {
        var a = Array.prototype.slice.call(arguments);
        a.unshift(TAG, TAG_STYLE);
        try { console.warn.apply(console, a); } catch (e) { /* noop */ }
    }
    function vlog() {
        if (!VERBOSE) return;
        var a = Array.prototype.slice.call(arguments);
        a.unshift(TAG, TAG_STYLE);
        try { console.log.apply(console, a); } catch (e) { /* noop */ }
    }

    /* ---------- ожидание PseudoServer и ProtoDict ---------- */
    var PS = null;
    var tries = 0;
    (function poll() {
        if (window.PseudoServer && window.ProtoDict) { start(); return; }
        if (++tries > 400) { warn('PseudoServer/ProtoDict не найдены — слой отключён'); return; }
        setTimeout(poll, 50);
    })();

    /* v1.4 -> слой активен; v1.5+ -> funcopen уже внутри псевдо-сервера */
    var IS_V15 = false;

    var ATTR_KEYS = {
        0: 'Id', 1: 'Uid', 2: 'Urs', 3: 'Name', 4: 'Modle', 5: 'Exp', 6: 'Sex',
        7: 'Vip', 8: 'Cash', 9: 'Grade', 10: 'Photo', 11: 'ExpMax', 13: 'RealYuanBao',
        14: 'HeroCoin', 32: 'HeadFrame', 33: 'HeroGridCnt', 34: 'HeroMaxGridCnt',
        41: 'CorpId', 52: 'CamPass', 94: 'VipState'
    };
    var BASE_ATTRS = {
        0: 1, 1: 0, 4: 0, 5: 0, 6: 1, 7: 0, 8: 50000, 9: 1, 10: 1, 11: 100,
        13: 500, 14: 0, 32: 1001, 33: 20, 34: 20, 41: 100, 52: 0, 94: 0
    };

    var activeSock = null;
    var lastPushedList = null;
    var lastPushedGrade = 0;

    /* ======================================================================
     * СОСТОЯНИЕ (через PseudoServer.state = общее хранилище в localStorage)
     * ====================================================================== */
    function getAttr(id) {
        var st = PS.state;
        if (st.attrs && st.attrs[id] !== undefined) return st.attrs[id];
        return BASE_ATTRS[id] !== undefined ? BASE_ATTRS[id] : 0;
    }

    function engineDay() {
        var st = PS.state;
        var first = (st.meta && st.meta.first_launch) || Date.now();
        return Math.floor((Date.now() - first) / 86400000) + 1;
    }

    function campaignProgress() {
        var st = PS.state;
        if (st.campaign && st.campaign.chapter_id) return st.campaign;
        var chapterId = 101, passId = 1010001;
        try {
            var data = window.Conf && window.Conf.CampaignData;
            if (data) {
                var keys = Object.keys(data);
                for (var i = 0; i < keys.length; i++) {
                    var ch = data[keys[i]];
                    if (ch && ch.PassId && Object.keys(ch.PassId).length) {
                        chapterId = +keys[i];
                        passId = +Object.keys(ch.PassId)[0];
                        break;
                    }
                }
            }
        } catch (e) { /* noop */ }
        return { chapter_id: chapterId, pass_id: passId };
    }

    /* ======================================================================
     * ПРОТОКОЛ (форматы пакетов v1.4, big-endian)
     * ====================================================================== */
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
        if (!p || !p.response) throw new Error('нет протокола ' + msgId);
        var msg = new p.response();
        if (obj) for (var k in obj) if (obj[k] !== undefined) msg[k] = obj[k];
        return p.response.encode(msg).finish();
    }
    function deliver(sock, msgId, obj, isPush) {
        sock._deliver(isPush ? packetPush(msgId, encResp(msgId, obj))
            : packetResponse(msgId, encResp(msgId, obj)));
    }

    /* ======================================================================
     * ВЫЧИСЛЕНИЕ СПИСКА ОТКРЫТЫХ ФУНКЦИЙ (Conf.ActivateData)
     * ====================================================================== */
    function funcCondSingle(key, val, ctx) {
        switch (key) {
            case 'RoleGrade': return ctx.grade >= val;
            case 'Vip': return ctx.vip >= val;
            case 'ServerStartTime': return ctx.day >= val;
            // CampChapterId/CampPassId обрабатываются парой в funcCondMet
            case 'CampChapterId':
            case 'CampPassId':
                return true;
            // условия, которые сервер не отслеживает (башни, королевы, ивенты)
            case 'CamMaxScore': case 'TowerKind': case 'TowerLv': case 'QueenCnt':
            case 'FiveServerTime': case 'ForChapterNo': case 'ForGateNo':
            case 'AppArmyEnd': case 'AppArmyStart': case 'FirstHeroRare':
            case 'StartDragonRuins': case 'StartStarAct': case 'OpenRegion':
            case 'NaturalDayStr':
                return false;
            default:
                vlog('неизвестное условие "' + key + '" — считаем выполненным');
                return true;
        }
    }

    function funcCondMet(cnf, ctx) {
        var v = cnf && cnf.Valum;
        if (!v) return true; // без условий — открыто всегда (Герои/Рюкзак/Битва)
        if (v.CampChapterId !== undefined) {
            // уровень ПРОЙДЕН, если текущий прогресс дальше него
            var passed = ctx.chapter > v.CampChapterId ||
                (ctx.chapter === v.CampChapterId && ctx.pass > (v.CampPassId || 0));
            if (!passed) return false;
        }
        for (var k in v) {
            if (k === 'OrCondition' || k === 'CampChapterId' || k === 'CampPassId') continue;
            if (!funcCondSingle(k, v[k], ctx)) return false;
        }
        var or = v.OrCondition;
        if (or && or.length) {
            var any = false;
            for (var i = 0; i < or.length; i++) {
                var alt = or[i], okAlt = true;
                for (var k2 in alt) {
                    if (!funcCondSingle(k2, alt[k2], ctx)) { okAlt = false; break; }
                }
                if (okAlt) { any = true; break; }
            }
            if (!any) return false;
        }
        return true;
    }

    function computeUnlockedFuncs() {
        var act = window.Conf && window.Conf.ActivateData;
        if (!act) return null;
        var prog = campaignProgress();
        var ctx = {
            grade: +getAttr(9) || 1,
            vip: +getAttr(7) || 0,
            day: engineDay(),
            chapter: prog.chapter_id,
            pass: prog.pass_id
        };
        var out = [];
        for (var id in act) {
            if (funcCondMet(act[id], ctx)) out.push(+id);
        }
        out.sort(function (a, b) { return a - b; });
        return out;
    }

    /* ======================================================================
     * СИНХРОНИЗАЦИЯ: пуш 3 (атрибуты) + пуш 213 (функции) + пуш 459 (уровень)
     * ====================================================================== */
    function pushAttrSync(sock, pairs) {
        try {
            var p = getProto(3);
            var InfoInt = window.role && window.role.S2c_InfoInt;
            if (!p || !p.response || !InfoInt) return;
            var msg = new p.response();
            msg.info = pairs.map(function (pr) {
                var kv = new InfoInt();
                kv.key = ATTR_KEYS[pr[0]] || ('attr_' + pr[0]);
                kv.value = pr[1];
                return kv;
            });
            sock._deliver(packetPush(3, p.response.encode(msg).finish()));
            vlog('пуш 3: ' + pairs.map(function (pr) { return pr[0] + '=' + pr[1]; }).join(', '));
        } catch (e) { warn('пуш 3 failed:', e && e.message); }
    }

    function funcOpenSync(sock, reason, force, rinfo) {
        try {
            var list = computeUnlockedFuncs();
            if (!list) { vlog('funcOpenSync(' + reason + '): Conf ещё не готов'); return false; }
            var grade = +getAttr(9) || 1;
            var changed = !lastPushedList ||
                list.length !== lastPushedList.length ||
                list.some(function (id, i) { return id !== lastPushedList[i]; });
            var gradeChanged = grade !== lastPushedGrade;
            if (!force && !changed && !gradeChanged) return false;

            // 1) синк атрибутов при изменении уровня
            if (gradeChanged || force) {
                var pairs = [[5, +getAttr(5) || 0], [9, grade]];
                if (+getAttr(11) > 0) pairs.push([11, +getAttr(11)]);
                pushAttrSync(sock, pairs);
            }

            // 2) полный список открытых функций
            deliver(sock, 213, { func_no: list }, true);

            // 3) повышение уровня — окно награды с новыми функциями (459)
            //    (при первом пуше после логина окно не показываем)
            if (lastPushedList !== null && grade > lastPushedGrade) {
                var prev = lastPushedList || [];
                var up = {
                    old_grade: lastPushedGrade,
                    new_grade: grade,
                    func_no: list.filter(function (id) { return prev.indexOf(id) < 0; })
                };
                if (rinfo && rinfo.length) up.rinfo = rinfo;
                deliver(sock, 459, up, true);
                log('пуш 459 (' + reason + '): уровень ' + lastPushedGrade + '->' + grade +
                    ', новых функций ' + up.func_no.length);
            }

            sock._funcPushed = true;
            lastPushedList = list;
            lastPushedGrade = grade;
            try {
                PS.state.meta.last_func_count = list.length;
                PS.save();
            } catch (e) { /* noop */ }
            log('пуш 213 (' + reason + '): функций ' + list.length +
                ' (Город ' + (list.indexOf(1152) >= 0 ? 'ок' : 'НЕТ') +
                ', Герои ' + (list.indexOf(1001) >= 0 ? 'ок' : 'НЕТ') +
                ', Рюкзак ' + (list.indexOf(1002) >= 0 ? 'ок' : 'НЕТ') +
                ', Битва ' + (list.indexOf(1004) >= 0 ? 'ок' : 'НЕТ') +
                ', Опыт ' + (list.indexOf(1113) >= 0 ? 'ок' : 'НЕТ') +
                ', Союз ' + (list.indexOf(1079) >= 0 ? 'ок' : 'НЕТ') + ')');
            return true;
        } catch (e) { warn('funcOpenSync failed:', e && e.message); return false; }
    }

    function ensureLoginPush(sock, t) {
        if (!sock || !sock._alive || sock._funcPushed) return;
        if (funcOpenSync(sock, 'login')) return;
        if (t > 80) { warn('Conf.ActivateData так и не загрузился'); return; }
        setTimeout(function () { ensureLoginPush(sock, t + 1); }, 250);
    }

    /* ======================================================================
     * ОПЫТ/УРОВЕНЬ ЗА ПОБЕДУ В КАМПАНИИ (102)
     *  RewardData уровня: RewardTag 'exp'/'cash'/'realyuanbao' -> атрибуты.
     *  Уровень по Conf.RoleUpGradeData (600 уровней, поле Exp).
     * ====================================================================== */
    function applyExp(gain) {
        var st = PS.state;
        var RUG = window.Conf && window.Conf.RoleUpGradeData;
        var oldGrade = +getAttr(9) || 1;
        var exp = (+getAttr(5) || 0) + (gain || 0);
        var grade = oldGrade, expMax = 0;
        try {
            if (RUG) {
                var guard = 0;
                while (grade < 600 && guard++ < 700) {
                    var need = (RUG[String(grade)] && +RUG[String(grade)].Exp) || 0;
                    if (need <= 0 || exp < need) break;
                    exp -= need;
                    grade++;
                }
                expMax = (RUG[String(grade)] && +RUG[String(grade)].Exp) || 0;
            }
        } catch (e) { warn('applyExp failed:', e && e.message); }
        st.attrs[5] = exp;
        st.attrs[9] = grade;
        if (expMax > 0) st.attrs[11] = expMax;
        PS.save();
        return { oldGrade: oldGrade, grade: grade, exp: exp, expMax: expMax };
    }

    function handleCampaignWin(sock, fid, result) {
        try {
            if (+result !== 1 || !fid) return;
            var passId = parseInt(fid, 10) || 0;
            if (passId < 100000) return; // не кампания (сюжетные 71xxx и пр.)
            var chapterId = Math.floor(passId / 10000);
            var cd = window.Conf && window.Conf.CampaignData;
            var conf = cd && cd[String(chapterId)];
            var pass = conf && conf.PassId ? conf.PassId[String(passId)] : null;
            if (!pass) return;
            var expGain = 0, cashGain = 0, diaGain = 0;
            var rd = pass.RewardNo && window.Conf.RewardData
                ? window.Conf.RewardData[String(pass.RewardNo)] : null;
            if (rd) {
                rd.forEach(function (group) {
                    var g = group && group[0];
                    if (!g) return;
                    if (g.RewardTag === 'exp') expGain += (g.AmountMin || 0);
                    else if (g.RewardTag === 'cash') cashGain += (g.AmountMin || 0);
                    else if (g.RewardTag === 'realyuanbao') diaGain += (g.AmountMin || 0);
                });
            }
            if (expGain <= 0) expGain = 60; // запасной опыт за победу
            var up = applyExp(expGain);
            if (cashGain > 0) { PS.state.attrs[8] = (+getAttr(8) || 0) + cashGain; }
            if (diaGain > 0) { PS.state.attrs[13] = (+getAttr(13) || 0) + diaGain; }
            if (cashGain > 0 || diaGain > 0) PS.save();
            log('победа ' + fid + ': опыт +' + expGain +
                (up.grade > up.oldGrade ? ' -> УРОВЕНЬ ' + up.grade : '') +
                (cashGain ? ', золото +' + cashGain : '') +
                (diaGain ? ', алмазы +' + diaGain : ''));
            var pairs = [[5, up.exp], [9, up.grade]];
            if (up.expMax > 0) pairs.push([11, up.expMax]);
            if (cashGain > 0) pairs.push([8, +getAttr(8) || 0]);
            if (diaGain > 0) pairs.push([13, +getAttr(13) || 0]);
            pushAttrSync(sock, pairs);
            funcOpenSync(sock, 'win');
        } catch (e) { warn('handleCampaignWin failed:', e && e.message); }
    }

    /* ======================================================================
     * ПЕРЕХВАТ WEBSOCKET (третий слой поверх StoryServer)
     * ====================================================================== */
    function start() {
        PS = window.PseudoServer;
        try { IS_V15 = parseFloat(PS.version) >= 1.5; } catch (e) { IS_V15 = false; }

        /* АВТОВХОД без экрана «Играть»: LoginScene.enter при AppVars.isH5SDK
         * сразу вызывает LoginCtrl.ins().login() -> msg 10 CorpAccount ->
         * создание роли или вход по слоту сохранения. Псевдо-серверу SDK
         * экран не нужен — логин идёт целиком через перехваченный WS. */
        try { window.AppVars.isH5SDK = 1; } catch (e) { warn('isH5SDK не установлен:', e && e.message); }

        var PrevWS = window.WebSocket; // конструктор StoryServer-обёртки
        window.WebSocket = function (url, protocols) {
            var sock = new PrevWS(url, protocols);
            var origSend = sock.send.bind(sock);
            sock.send = function (data) {
                if (sock.readyState !== 1) return;
                try {
                    var dv = new DataView(data);
                    if (dv.byteLength < 8) return origSend(data);
                    var msgId = dv.getUint16(0, false);
                    var payload = new Uint8Array(data, 8, dv.byteLength - 8);

                    if (!window.ProtoDict) {
                        setTimeout(function () { try { sock.send(data); } catch (e) { warn(e && e.message); } }, 120);
                        return;
                    }

                    activeSock = sock;

                    // 5 (гейтвей) / 191 (данные роли) — после ответа пушим 213
                    if (msgId === 5 || msgId === 191) {
                        origSend(data);
                        if (!sock._funcPushed) {
                            setTimeout(function () { ensureLoginPush(sock, 0); }, 60);
                        }
                        return;
                    }

                    // 102 итог боя: кампанию дополняем опытом/уровнем
                    if (msgId === 102 && !IS_V15) {
                        var req = decodeReq(102, payload);
                        var fid = req && req.fid !== undefined ? String(req.fid) : '';
                        var result = req && req.result;
                        origSend(data); // v1.4 обновит кампанию, StoryServer — сюжет
                        handleCampaignWin(sock, fid, result);
                        return;
                    }

                    return origSend(data);
                } catch (e) {
                    warn('перехват не удался:', e && e.message);
                    try { return origSend(data); } catch (e2) { warn(e2 && e2.message); }
                }
            };
            return sock;
        };
        window.WebSocket.prototype = PrevWS.prototype;

        /* вотчер: правки состояния из дебаг-админки подхватываются сами */
        setInterval(function () {
            if (!activeSock || !activeSock._alive || !activeSock._funcPushed) return;
            try { funcOpenSync(activeSock, 'watch'); }
            catch (e) { warn('watcher failed:', e && e.message); }
        }, 2500);

        /* API для дебаг-админки */
        if (!PS.refreshFuncOpen) {
            PS.refreshFuncOpen = function () {
                if (!activeSock || !activeSock._alive) {
                    log('нет активного сокета — изменения вступят при следующем входе');
                    return false;
                }
                try { return funcOpenSync(activeSock, 'admin', true); }
                catch (e) { warn('refreshFuncOpen failed:', e && e.message); return false; }
            };
        }
        if (!PS.unlockedFuncs) {
            PS.unlockedFuncs = function () { return computeUnlockedFuncs(); };
        }

        log(IS_V15
            ? 'PseudoServer v1.5+ обнаружен — слой в режиме совместимости'
            : 'готов: пуш 213 после логина, опыт/уровень за победу, вотчик 2.5с. Вкладки: Город 1152/Герои 1001/Рюкзак 1002/Битва 1004/Опыт 1113/Арена 1041/Союз 1079');
    }
})();
