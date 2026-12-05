/**
 * ============================================================================
 *  KUCHKA PSEUDO-SERVER  v1.1
 * ============================================================================
 *  Псевдо-локальный сервер для игры (Egret + protobuf), работающий целиком
 *  в браузере пользователя. Перехватывает:
 *    - XMLHttpRequest  (HTTP-эндпоинты mlogin/*, api/*) -> отдаёт локальный JSON
 *    - WebSocket       (протокол falcon.GameSocket)     -> эмулирует игровой сервер
 *
 *  Всё игровое состояние (аккаунт, атрибуты роли, кэш ответов сервера)
 *  сохраняется в localStorage браузера ("кеш браузера"), поэтому данные
 *  переживают перезагрузку страницы и перезаходы.
 *
 *  Форматы пакетов (big-endian, как egret.ByteArray):
 *    Клиент -> Сервер : [msgId u16][crc16 u16][seq u32][protobuf payload]
 *    Сервер -> Клиент (ответ)  : [msgId u16][errCode u16][protobuf payload]
 *    Сервер -> Клиент (push)   : [msgId u16][protobuf payload]
 *
 *  Отладка: window.PseudoServer  (dump / reset / exportSave / log)
 * ============================================================================
 */
(function () {
    'use strict';

    var VERSION = '1.1';
    var TAG = '%c[PseudoServer]';
    var TAG_STYLE = 'color:#0a7d32;font-weight:bold';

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
    function vlog() {
        if (!VERBOSE) return;
        var args = Array.prototype.slice.call(arguments);
        args.unshift(TAG, TAG_STYLE);
        try { console.log.apply(console, args); } catch (e) { /* noop */ }
    }
    var VERBOSE = false; /* переключается через PseudoServer.setVerbose(true) */

    log('инициализация псевдо-локального сервера...');

    /* ======================================================================
     * 1. ПАРСИНГ URL-ПАРАМЕТРОВ (?user=xxx — слот сохранения)
     * ====================================================================== */
    var QS = {};
    try {
        location.search.replace(/^\?/, '').split('&').forEach(function (p) {
            var kv = p.split('=');
            if (kv[0]) QS[kv[0]] = decodeURIComponent((kv[1] || '').replace(/\+/g, ' '));
        });
    } catch (e) { /* noop */ }

    /* ======================================================================
     * 2. ХРАНИЛИЩЕ (localStorage = "кеш браузера")
     * ====================================================================== */
    var SAVE_SLOT = QS.user || 'kuchka_local';
    var LS_PREFIX = 'kuchka_ps_v1_' + SAVE_SLOT + '_';

    function lsGet(key, def) {
        try {
            var raw = localStorage.getItem(LS_PREFIX + key);
            return raw ? JSON.parse(raw) : def;
        } catch (e) { return def; }
    }
    function lsSet(key, val) {
        try { localStorage.setItem(LS_PREFIX + key, JSON.stringify(val)); }
        catch (e) { warn('ошибка записи в localStorage:', e && e.message); }
    }

    var store = {
        account: lsGet('account', null),   // {uid,name,sex,created_at}
        attrs:   lsGet('attrs',   {}),     // числовые атрибуты: {attrId: value}
        sattrs:  lsGet('sattrs',  {}),     // строковые атрибуты: {key: value}
        cache:   lsGet('cache',   {}),     // кэш ответов: {msgId: base64}
        meta:    lsGet('meta', {
            created: Date.now(),
            first_launch: Date.now(),
            total_online_sec: 0,
            session_start: 0
        }),
        log:     lsGet('log', [])          // журнал последних событий (для дебага)
    };

    function persist() {
        lsSet('account', store.account);
        lsSet('attrs',   store.attrs);
        lsSet('sattrs',  store.sattrs);
        lsSet('cache',   store.cache);
        lsSet('meta',    store.meta);
        lsSet('log',     store.log);
    }

    function addLog(text) {
        try {
            store.log.push(Date.now() + ' ' + text);
            if (store.log.length > 200) store.log.splice(0, store.log.length - 200);
        } catch (e) { /* noop */ }
    }

    /* ======================================================================
     * 3. AppVars — конфиг, который раньше отдавал SDK платформы.
     *    Без него игра падает на самом старте.
     * ====================================================================== */
    var BASE_ATTRS = {
        // attrId: значение по умолчанию для нового аккаунта
        0: 1,      // Id (role tid)
        1: 0,      // Uid (заполнится после создания роли)
        4: 0,      // Modle
        5: 0,      // Exp
        6: 1,      // Sex
        7: 0,      // Vip
        8: 50000,  // Cash (золото)
        9: 1,      // Grade (уровень)
        10: 1,     // Photo (аватар)
        11: 100,   // ExpMax
        13: 500,   // RealYuanBao (алмазы)
        14: 0,     // HeroCoin
        32: 0,     // HeadFrame
        33: 20,    // HeroGridCnt
        34: 20,    // HeroMaxGridCnt
        41: 100,   // CorpId
        52: 0,     // CamPass
        94: 0      // VipState
    };

    window.AppVars = (function () {
        var v = {
            user: SAVE_SLOT,
            srvaddr: '127.0.0.1',
            srvport: 9700,
            ssl: false,
            pfid: 100,
            appid: 0,
            serverid: 1,
            serverName: 'Кучка-Локал',
            server_status: 1,
            loginAPI: '/',
            lang: 'cn',
            langCode: 'cn',
            regionNo: 0,
            pwd: '0',
            res: ''
            // ВАЖНО: phpEncKey НЕ задаём — иначе клиент начнёт XOR-расшифровывать
            // HTTP-ответы. Мы отдаём их в открытом виде.
        };
        return v;
    })();
    // параметр ?user= перекрывает слот сохранения
    if (QS.user) window.AppVars.user = String(QS.user);

    log('AppVars готов, слот сохранения: "' + SAVE_SLOT + '"');

    /* ======================================================================
     * 4. УТИЛИТЫ ПРОТОКОЛА
     * ====================================================================== */
    function b64FromBytes(u8) {
        var s = '';
        for (var i = 0; i < u8.length; i += 0x8000) {
            s += String.fromCharCode.apply(null, u8.subarray(i, i + 0x8000));
        }
        return btoa(s);
    }
    function bytesFromB64(b64) {
        var s = atob(b64), u8 = new Uint8Array(s.length);
        for (var i = 0; i < s.length; i++) u8[i] = s.charCodeAt(i);
        return u8;
    }

    function getProto(msgId) {
        try {
            if (window.ProtoDict && window.ProtoDict.getProto) {
                return window.ProtoDict.getProto(msgId);
            }
        } catch (e) { /* noop */ }
        return null;
    }

    function decodeRequest(msgId, payload) {
        var p = getProto(msgId);
        if (p && p.request) {
            try { return p.request.decode(payload); }
            catch (e) { warn('decode req ' + msgId + ' failed:', e && e.message); }
        }
        return {};
    }

    /** Создаёт ответ по умолчанию (все поля = дефолты protobuf-класса) */
    function defaultResponseBytes(msgId) {
        var p = getProto(msgId);
        if (p && p.response) {
            try {
                var msg = new p.response();
                return p.response.encode(msg).finish();
            } catch (e) {
                warn('encode resp ' + msgId + ' failed:', e && e.message);
            }
        }
        return new Uint8Array(0);
    }

    /** Сборка серверного пакета-ответа: [msgId][err][payload] */
    function packetResponse(msgId, errCode, payloadBytes) {
        var n = payloadBytes.length;
        var buf = new Uint8Array(4 + n);
        buf[0] = (msgId >> 8) & 0xff;
        buf[1] = msgId & 0xff;
        buf[2] = (errCode >> 8) & 0xff;
        buf[3] = errCode & 0xff;
        buf.set(payloadBytes, 4);
        return buf.buffer;
    }

    /** Сборка серверного push-пакета: [msgId][payload] */
    function packetPush(msgId, payloadBytes) {
        var n = payloadBytes.length;
        var buf = new Uint8Array(2 + n);
        buf[0] = (msgId >> 8) & 0xff;
        buf[1] = msgId & 0xff;
        buf.set(payloadBytes, 2);
        return buf.buffer;
    }

    /* ======================================================================
     * 5. ИГРОВАЯ ЛОГИКА ПСЕВДО-СЕРВЕРА
     * ====================================================================== */
    var ATTR_KEYS = {
        0: 'Id', 1: 'Uid', 2: 'Urs', 3: 'Name', 4: 'Modle', 5: 'Exp', 6: 'Sex',
        7: 'Vip', 8: 'Cash', 9: 'Grade', 10: 'Photo', 11: 'ExpMax', 13: 'RealYuanBao',
        14: 'HeroCoin', 32: 'HeadFrame', 33: 'HeroGridCnt', 34: 'HeroMaxGridCnt',
        41: 'CorpId', 52: 'CamPass', 94: 'VipState'
    };
    var STRING_ATTRS = { Name: 1, Urs: 1, ClubName: 1, ArmyClubName: 1 };

    function engineDay() {
        var first = store.meta.first_launch || Date.now();
        return Math.floor((Date.now() - first) / 86400000) + 1;
    }
    function unixNow() { return Math.floor(Date.now() / 1000); }
    function tzHours() { return -new Date().getTimezoneOffset() / 60; }

    function ensureAccountDefaults() {
        for (var id in BASE_ATTRS) {
            if (store.attrs[id] === undefined) store.attrs[id] = BASE_ATTRS[id];
        }
    }

    /** Получить значение атрибута по числовому id */
    function getAttr(id) {
        if (store.attrs[id] !== undefined) return store.attrs[id];
        return BASE_ATTRS[id] !== undefined ? BASE_ATTRS[id] : 0;
    }

    /** Внутренние хэндлеры, требующие особой логики */
    var handlers = {

        /** 10 login.C2s_CorpAccount -> login.S2c_PlayerList */
        10: function (req, msgId) {
            var proto = getProto(msgId);
            if (!store.account) {
                // пустой pinfos -> клиент предложит создать роль
                return { bytes: defaultResponseBytes(msgId) };
            }
            ensureAccountDefaults();
            var OnePlayer = null;
            try { OnePlayer = window.login.OnePlayerInfo; } catch (e) { /* noop */ }
            var info = OnePlayer ? new OnePlayer() : {};
            info.uid = String(store.account.uid);
            info.name = String(store.account.name);
            info.grade = +getAttr(9) || 1;
            info.sex = +getAttr(6) || 0;
            info.birthday = 0;
            var p = new proto.response();
            p.pinfos = [info];
            return { bytes: proto.response.encode(p).finish() };
        },

        /** 11 login.C2s_PlayerName -> login.S2c_PlayerName (проверка имени) */
        11: function (req) {
            try {
                var proto11 = getProto(11);
                var r = new proto11.response();
                r.exist = 0; // имя свободно
                return { bytes: proto11.response.encode(r).finish() };
            } catch (e) { return { bytes: defaultResponseBytes(11) }; }
        },

        /** 8 login.C2s_PlayerAdd -> login.S2c_PlayerList (создание роли) */
        8: function (req) {
            var name = (req && req.name) || 'Игрок';
            var sex = (req && req.sex) || 0;
            var uid = 10001;
            try { uid = 10000 + Math.floor(Math.random() * 89999); } catch (e) { /* noop */ }
            store.account = { uid: uid, name: name, sex: sex, created_at: Date.now() };
            store.attrs = {};
            store.sattrs = {};
            store.cache = {}; // новая роль — сбрасываем кэш прошлых ответов
            ensureAccountDefaults();
            store.attrs[1] = uid;
            store.attrs[6] = sex;
            store.sattrs['Name'] = name;
            store.sattrs['Urs'] = SAVE_SLOT;
            addLog('создан аккаунт uid=' + uid + ' name=' + name);
            log('создан новый аккаунт:', name, 'uid=' + uid);
            persist();
            // ответ как в 10
            return handlers[10](req, 10);
        },

        /** 26 login.C2s_PlayerEnter -> login.S2c_ServerInfo (адрес "гейтвея") */
        26: function (req) {
            var p = getProto(26);
            var r = new p.response();
            r.ip = '127.0.0.1';   // реальное подключение не произойдёт: WebSocket перехвачен
            r.port = 9700;
            r.sport = 9700;
            r.secret = 'pseudo-local-secret';
            vlog('player enter uid=' + (req && req.uid));
            return { bytes: p.response.encode(r).finish() };
        },

        /** 5 login.C2s_C2GateServer -> login.S2c_C2GateServer (верификация гейтвея) */
        5: function (req) {
            var p = getProto(5);
            var r = new p.response();
            r.server_name = window.AppVars.serverName;
            r.login_day = engineDay();
            r.last_onlinesce = 0;
            // после верификации пушим серверное время (клиент слушает 181) и держим интервал
            return {
                bytes: p.response.encode(r).finish(),
                after: function (sock) {
                    pushServerTime(sock);
                    if (!sock._timeTimer) {
                        sock._timeTimer = setInterval(function () {
                            if (sock._alive) pushServerTime(sock);
                        }, 60000);
                    }
                }
            };
        },

        /** 410 role.C2s_heartbeat (каждые 3с) */
        410: function () {
            var p = getProto(410);
            var r = new p.response();
            r.engine_day = engineDay();
            r.engine_time = unixNow();
            return { bytes: p.response.encode(r).finish() };
        },

        /** 411 role.C2s_Engine_Day */
        411: function () {
            var p = getProto(411);
            var r = new p.response();
            r.engine_day = engineDay();
            r.engine_time = unixNow();
            return { bytes: p.response.encode(r).finish() };
        },

        /** 191 role.C2s_Info -> role.S2c_Info (все атрибуты роли) */
        191: function () {
            ensureAccountDefaults();
            if (store.account) {
                store.attrs[1] = store.attrs[1] || store.account.uid;
                if (!store.sattrs['Name']) store.sattrs['Name'] = store.account.name;
            }
            var p = getProto(191);
            var resp = new p.response();
            var InfoInt = null, InfoString = null;
            try { InfoInt = window.role.S2c_InfoInt; InfoString = window.role.S2c_InfoString; }
            catch (e) { /* noop */ }
            var iinfo = [], sinfo = [];
            if (InfoInt) {
                for (var id in store.attrs) {
                    var kv = new InfoInt();
                    kv.key = ATTR_KEYS[id] || ('attr_' + id);
                    kv.value = +store.attrs[id] || 0;
                    iinfo.push(kv);
                }
            }
            if (InfoString) {
                for (var key in store.sattrs) {
                    var sv = new InfoString();
                    sv.key = key;
                    sv.value = String(store.sattrs[key]);
                    sinfo.push(sv);
                }
            }
            log('отдаю данные роли: ' + iinfo.length + ' int / ' + sinfo.length + ' string атрибутов');
            return { bytes: p.response.encode(resp).finish() };
        },

        /** 1352 role.C2s_dayonlinetime (время онлайн) */
        1352: function () {
            var p = getProto(1352);
            var r = new p.response();
            var sessionSec = store.meta.session_start
                ? Math.max(0, Math.floor((Date.now() - store.meta.session_start) / 1000))
                : 0;
            r.onlinetime = sessionSec;
            r.tonlinetime = (store.meta.total_online_sec || 0) + sessionSec;
            r.type = 1;
            r.left_time = 0;
            return { bytes: p.response.encode(r).finish() };
        },

        /** 157 campaign.C2s_campaign -> campaign.S2c_campaign (прогресс кампании).
         *  Данные вычисляем ИЗ КОНФИГА ИГРЫ: первая глава + первый уровень.
         *  chapter_id=0 невалиден и ломал battleInfoBack (reading 'PassId'). */
        157: function () {
            var p = getProto(157);
            var r = new p.response();
            var chapterId = 1, passId = 10001;
            try {
                var data = window.Conf && window.Conf.CampaignData;
                if (data) {
                    var keys = Object.keys(data);
                    for (var i = 0; i < keys.length; i++) {
                        var ch = data[keys[i]];
                        if (ch && ch.PassId && Object.keys(ch.PassId).length) {
                            chapterId = +keys[i] || (1e-4 * (+Object.keys(ch.PassId)[0]) | 0);
                            passId = +Object.keys(ch.PassId)[0];
                            break;
                        }
                    }
                }
            } catch (e) { warn('campaign conf read failed:', e && e.message); }
            r.player_pass = [];          // новая роль: ничего не пройдено
            r.chapter_id = chapterId;
            r.pass_id = passId;
            r.state = 0;                 // 0 = текущий уровень не пройден
            r.time = 0;
            log('кампания: chapter=' + chapterId + ' pass=' + passId);
            return { bytes: p.response.encode(r).finish() };
        }
    };

    /** Пуш серверного времени (msg 181 login.S2c_ServerTime, push-формат без errCode) */
    function pushServerTime(sock) {
        try {
            var proto = getProto(181) || (window.login && { response: window.login.S2c_ServerTime });
            if (!proto || !proto.response) return;
            var r = new proto.response();
            r.time = unixNow();
            r.timezone_hour = Math.round(tzHours());
            sock._deliver(packetPush(181, proto.response.encode(r).finish()));
        } catch (e) { warn('push 181 failed:', e && e.message); }
    }

    /* ID, ответ которых не кэшируется (динамические / на каждое действие) */
    var VOLATILE = { 410: 1, 411: 1, 5: 1, 8: 1, 10: 1, 11: 1, 26: 1, 191: 1, 1352: 1, 157: 1, 102: 1, 393: 1, 504: 1, 714: 1, 20: 1 };

    /* ======================================================================
     * 6. ВИРТУАЛЬНЫЙ WEBSOCKET
     * ====================================================================== */
    function PseudoWebSocket(url, protocols) {
        this.url = url;
        this.protocols = protocols || null;
        this.binaryType = 'arraybuffer';
        this.readyState = 0; // CONNECTING
        this.bufferedAmount = 0;
        this.extensions = '';
        this.protocol = '';
        this.onopen = null;
        this.onmessage = null;
        this.onclose = null;
        this.onerror = null;
        this._alive = true;
        this._timeTimer = null;
        var self = this;
        setTimeout(function () {
            if (!self._alive) return;
            self.readyState = 1; // OPEN
            log('WS подключён (эмуляция):', url);
            addLog('WS open ' + url);
            persist();
            if (self.onopen) { try { self.onopen({ type: 'open' }); } catch (e) { warn('onopen handler error', e && e.message); } }
        }, 30);
    }
    PseudoWebSocket.CONNECTING = 0;
    PseudoWebSocket.OPEN = 1;
    PseudoWebSocket.CLOSING = 2;
    PseudoWebSocket.CLOSED = 3;

    PseudoWebSocket.prototype._deliver = function (arrayBuffer) {
        var self = this;
        if (!this._alive) return;
        // небольшая "сетевая" задержка, чтобы клиент успел зарегистрировать колбэки
        setTimeout(function () {
            if (!self._alive || self.readyState !== 1) return;
            if (self.onmessage) {
                try { self.onmessage({ data: arrayBuffer }); }
                catch (e) { warn('onmessage handler error (msg):', e && e.message); }
            }
        }, 5);
    };

    PseudoWebSocket.prototype.send = function (data) {
        if (this.readyState !== 1) return;
        try {
            handleClientPacket(this, data);
        } catch (e) {
            warn('ошибка обработки пакета:', e && e.message);
        }
    };

    PseudoWebSocket.prototype.close = function (code, reason) {
        if (!this._alive) return;
        this._alive = false;
        this.readyState = 3;
        if (this._timeTimer) { clearInterval(this._timeTimer); this._timeTimer = null; }
        persist();
        var self = this;
        setTimeout(function () {
            if (self.onclose) { try { self.onclose({ code: code || 1000, reason: reason || 'pseudo-close', wasClean: true }); } catch (e) { /* noop */ } }
        }, 10);
    };

    /** Разбор клиентского пакета и диспетчеризация */
    function handleClientPacket(sock, data) {
        var dv = new DataView(data);
        if (dv.byteLength < 8) { warn('короткий пакет, пропущен'); return; }
        var msgId = dv.getUint16(0, false);           // big-endian
        var crc = dv.getUint16(2, false);             // клиентский CRC (не проверяем)
        var seq = dv.getUint32(4, false);             // последовательность
        var payload = new Uint8Array(data, 8, dv.byteLength - 8);

        if (msgId !== 410) vlog('<< C2S msg=' + msgId + ' seq=' + seq + ' len=' + payload.length);

        // protobuf-неймспейсы могли ещё не догрузиться — откладываем обработку
        if (!window.ProtoDict) {
            setTimeout(function () { try { handleClientPacket(sock, data); } catch (e) { warn(e && e.message); } }, 120);
            return;
        }

        var req = decodeRequest(msgId, payload);
        var result = null;

        if (handlers[msgId]) {
            result = handlers[msgId](req, msgId);
        } else if (getProto(msgId) && getProto(msgId).response) {
            // общий случай: кэш -> дефолт (и кэшируем)
            var cached = store.cache[msgId];
            if (cached && !VOLATILE[msgId]) {
                result = { bytes: bytesFromB64(cached) };
            } else {
                var bytes = defaultResponseBytes(msgId);
                if (!VOLATILE[msgId]) { store.cache[msgId] = b64FromBytes(bytes); persist(); }
                result = { bytes: bytes };
            }
        } else {
            warn('нет протокола для msg=' + msgId + ' — ответ не отправляется');
            return;
        }

        if (msgId !== 410) vlog('>> S2C msg=' + msgId + ' err=0 len=' + (result.bytes ? result.bytes.length : 0));
        sock._deliver(packetResponse(msgId, 0, result.bytes));
        if (result.after) result.after(sock);
    }

    /* ======================================================================
     * 7. ПОДМЕНА WebSocket
     * ====================================================================== */
    var RealWebSocket = window.WebSocket;
    window.WebSocket = function (url, protocols) {
        // Перехватываем все подключения игры (ws:// или wss:// к "игровому серверу")
        return new PseudoWebSocket(url, protocols);
    };
    window.WebSocket.prototype = RealWebSocket.prototype;
    ['CONNECTING', 'OPEN', 'CLOSING', 'CLOSED'].forEach(function (k) {
        try { window.WebSocket[k] = RealWebSocket[k]; } catch (e) { /* noop */ }
    });

    /* ======================================================================
     * 8. ПЕРЕХВАТ XHR (HTTP-эндпоинты платформы)
     * ====================================================================== */
    function jsonResp(obj) { return JSON.stringify(obj); }

    var serverNameShort = 'С1-Кучка';

    function httpResponseFor(path, query) {
        // query — строка параметров после "?"
        var params = {};
        (query || '').split('&').forEach(function (kv) {
            var p = kv.split('=');
            if (p[0]) params[p[0]] = decodeURIComponent((p[1] || '').replace(/\+/g, ' '));
        });

        if (path.indexOf('mlogin/serverlist') >= 0) {
            return jsonResp({
                lastserver: {
                    last_server: [],
                    default_server: {
                        server_id: 1, name: serverNameShort, zone_name: '',
                        server_status: 1, available: 1, mergeid: 0, online: 0,
                        chid: 0, is_new: 0
                    }
                },
                server_zone_info: { '1': { zone_name: 'Локальный', zone_id: 1 } },
                params: 'account=' + SAVE_SLOT,
                isBan: 0
            });
        }

        if (path.indexOf('mlogin/getServerZone') >= 0) {
            return jsonResp({ server_zone_info: { '1': { zone_name: 'Локальный', zone_id: 1 } } });
        }

        if (path.indexOf('mlogin/notice') >= 0 || path.indexOf('api/notice') >= 0) {
            return jsonResp([]);
        }

        if (path.indexOf('api/getEnterIconConfig') >= 0) {
            return jsonResp({});
        }

        if (path.indexOf('mlogin/?') >= 0 || (path.indexOf('mlogin/') >= 0 && params.serverId !== undefined)) {
            // login: JSON мержится прямо в window.AppVars клиентом
            return jsonResp({
                user: SAVE_SLOT,
                srvaddr: '127.0.0.1',
                srvport: 9700,
                ssl: 0,
                pfid: 100,
                serverid: 1,
                server_status: 1,
                serverName: window.AppVars.serverName,
                login_limit: 0,
                timestamp: Math.floor(Date.now() / 1000)
            });
        }

        // прочие api/* — пустой объект, чтобы не ломать парсеры
        return jsonResp({});
    }

    var XHR_PATH_RE = /mlogin|api\//;
    var origOpen = XMLHttpRequest.prototype.open;
    var origSend = XMLHttpRequest.prototype.send;

    XMLHttpRequest.prototype.open = function (method, url) {
        this._ps_marked = false;
        try {
            var u = String(url || '');
            if (XHR_PATH_RE.test(u) && u.indexOf('://') < 0) {
                this._ps_marked = true;
                this._ps_url = u;
                vlog('HTTP перехвачен:', u);
            }
        } catch (e) { /* noop */ }
        return origOpen.apply(this, arguments);
    };

    XMLHttpRequest.prototype.send = function (body) {
        var xhr = this;
        if (!xhr._ps_marked) return origSend.apply(this, arguments);
        var text = httpResponseFor(xhr._ps_url, String(xhr._ps_url).split('?')[1] || '');
        setTimeout(function () {
            try {
                Object.defineProperty(xhr, 'readyState', { value: 4, configurable: true });
                Object.defineProperty(xhr, 'status', { value: 200, configurable: true });
                Object.defineProperty(xhr, 'statusText', { value: 'OK', configurable: true });
                Object.defineProperty(xhr, 'responseText', { value: text, configurable: true });
                Object.defineProperty(xhr, 'response', { value: text, configurable: true });
                if (typeof xhr.onreadystatechange === 'function') {
                    try { xhr.onreadystatechange(); } catch (e) { /* noop */ }
                }
                // egret.HttpRequest слушает событие load
                xhr.dispatchEvent(new Event('load'));
                if (typeof xhr.onload === 'function') { try { xhr.onload(); } catch (e) { /* noop */ } }
            } catch (e) {
                warn('fake XHR completion failed:', e && e.message);
            }
        }, 10);
    };

    /* ======================================================================
     * 9. УЧЁТ ВРЕМЕНИ ОНЛАЙН
     * ====================================================================== */
    setInterval(persist, 30000);
    window.addEventListener('beforeunload', function () {
        if (store.meta.session_start) {
            var sessionSec = Math.floor((Date.now() - store.meta.session_start) / 1000);
            store.meta.total_online_sec = (store.meta.total_online_sec || 0) + sessionSec;
            store.meta.session_start = 0;
            persist();
        }
    });
    // старт сессии
    store.meta.session_start = Date.now();
    persist();

    /* ======================================================================
     * 10. ОТЛАДОЧНЫЙ API
     * ====================================================================== */
    window.PseudoServer = {
        version: VERSION,
        slot: SAVE_SLOT,
        setVerbose: function (v) { VERBOSE = !!v; log('verbose =', !!v); },
        get state() { return store; },
        save: persist,
        dump: function () {
            return {
                version: VERSION,
                slot: SAVE_SLOT,
                account: store.account,
                attrs: store.attrs,
                sattrs: store.sattrs,
                cached_msgs: Object.keys(store.cache),
                meta: store.meta,
                log: store.log.slice(-40)
            };
        },
        reset: function () {
            ['account', 'attrs', 'sattrs', 'cache', 'meta', 'log'].forEach(function (k) {
                try { localStorage.removeItem(LS_PREFIX + k); } catch (e) { /* noop */ }
            });
            log('сохранение слота "' + SAVE_SLOT + '" сброшено. Перезагрузите страницу.');
        },
        exportSave: function () {
            return JSON.stringify({
                v: VERSION, slot: SAVE_SLOT,
                account: store.account, attrs: store.attrs, sattrs: store.sattrs,
                cache: store.cache, meta: store.meta
            });
        },
        importSave: function (json) {
            try {
                var data = typeof json === 'string' ? JSON.parse(json) : json;
                if (data.account) store.account = data.account;
                if (data.attrs) store.attrs = data.attrs;
                if (data.sattrs) store.sattrs = data.sattrs;
                if (data.cache) store.cache = data.cache;
                if (data.meta) store.meta = data.meta;
                persist();
                log('сохранение импортировано. Перезагрузите страницу.');
                return true;
            } catch (e) { warn('importSave failed:', e && e.message); return false; }
        }
    };

    log('готов. Отладка: window.PseudoServer.dump() | сброс сохранения: PseudoServer.reset()');
})();
