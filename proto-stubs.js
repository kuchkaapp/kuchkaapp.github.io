/**
 * ============================================================================
 *  KUCHKA PROTO STUBS v1.0 — восстановление утерянных protobuf-определений
 * ============================================================================
 *  В protobuf-bundles.min.js отсутствует неймспейс "limitsendgift", на который
 *  ссылается ProtoDict в main.min.js (сообщения 3217/3218/3219). Из-за этого
 *  ProtoDict.init() падал с ReferenceError и словарь протоколов не
 *  инициализировался вообще.
 *
 *  Файл восстанавливает недостающие определения в стиле protobufjs (static),
 *  совместимо по формату вызовов с protobuf-bundles.min.js.
 *  Поле actStatus в S2c_RequestMain и ui_info в S2c_MainUi восстановлены по
 *  коду LimitTimeGiftModel (main.min.js): pushMainUI / onMainUI / getInfos.
 * ============================================================================
 */
(function () {
    'use strict';
    var $protobuf = window.protobuf;
    if (!$protobuf) { console.warn('[ProtoStubs] protobuf.js не загружен'); return; }
    $protobuf.roots.default = window;
    var $Reader = $protobuf.Reader, $Writer = $protobuf.Writer, $util = $protobuf.util,
        $root = $protobuf.roots.default || ($protobuf.roots.default = {});

    try {
        $root.limitsendgift = function () {
            var e = {};

            function ctor(def) { return function (p) { if (p) for (var k = Object.keys(p), i = 0; i < k.length; ++i) null != p[k[i]] && (this[k[i]] = p[k[i]]); }; }

            /** C2s_RequestMain — пустой запрос (клиент шлёт {place_holder:1}) */
            e.C2s_RequestMain = (function () {
                var t = ctor();
                t.prototype.place_holder = 0;
                t.encode = function (e, t) {
                    t = t || $Writer.create();
                    // поле place_holder намеренно не пишем — совместимо с пустым запросом
                    return t;
                };
                t.decode = function (e, t) {
                    e instanceof $Reader || (e = $Reader.create(e));
                    for (var r = void 0 === t ? e.len : e.pos + t, o = new $root.limitsendgift.C2s_RequestMain(); e.pos < r;) {
                        var n = e.uint32();
                        switch (n >>> 3) { case 1: o.place_holder = e.int32(); break; default: e.skipType(7 & n); }
                    }
                    return o;
                };
                return t;
            })();

            /** S2c_RequestMain { actStatus: bool } */
            e.S2c_RequestMain = (function () {
                var t = ctor();
                t.prototype.actStatus = 0;
                t.encode = function (e, t) {
                    return (t = t || $Writer.create()).uint32(8).bool(!!e.actStatus), t;
                };
                t.decode = function (e, t) {
                    e instanceof $Reader || (e = $Reader.create(e));
                    for (var r = void 0 === t ? e.len : e.pos + t, o = new $root.limitsendgift.S2c_RequestMain(); e.pos < r;) {
                        var n = e.uint32();
                        switch (n >>> 3) { case 1: o.actStatus = e.bool(); break; default: e.skipType(7 & n); }
                    }
                    return o;
                };
                return t;
            })();

            /** C2s_take_reward { giftNo, giftSubNo } */
            e.C2s_take_reward = (function () {
                var t = ctor();
                t.prototype.giftNo = 0;
                t.prototype.giftSubNo = 0;
                t.encode = function (e, t) {
                    return (t = t || $Writer.create()).uint32(8).int32(e.giftNo || 0), t.uint32(16).int32(e.giftSubNo || 0), t;
                };
                t.decode = function (e, t) {
                    e instanceof $Reader || (e = $Reader.create(e));
                    for (var r = void 0 === t ? e.len : e.pos + t, o = new $root.limitsendgift.C2s_take_reward(); e.pos < r;) {
                        var n = e.uint32();
                        switch (n >>> 3) { case 1: o.giftNo = e.int32(); break; case 2: o.giftSubNo = e.int32(); break; default: e.skipType(7 & n); }
                    }
                    return o;
                };
                return t;
            })();

            /** S2c_take_reward — результат выдачи награды (пустой для оффлайн-режима) */
            e.S2c_take_reward = (function () {
                var t = ctor();
                t.encode = function (e, t) { return t = t || $Writer.create(), t; };
                t.decode = function (e, t) {
                    e instanceof $Reader || (e = $Reader.create(e));
                    for (var r = void 0 === t ? e.len : e.pos + t, o = new $root.limitsendgift.S2c_take_reward(); e.pos < r;) {
                        var n = e.uint32();
                        e.skipType(7 & n);
                    }
                    return o;
                };
                return t;
            })();

            /** UiInfo { giftNo, etime, take_reward[] } */
            e.UiInfo = (function () {
                var t = ctor();
                t.prototype.giftNo = 0;
                t.prototype.etime = 0;
                t.prototype.take_reward = $util.emptyArray;
                t.encode = function (e, t) {
                    t = t || $Writer.create();
                    t.uint32(8).int32(e.giftNo || 0);
                    t.uint32(16).int32(e.etime || 0);
                    if (null != e.take_reward && e.take_reward.length) {
                        for (var r = 0; r < e.take_reward.length; ++r) t.uint32(24).int32(e.take_reward[r]);
                    }
                    return t;
                };
                t.decode = function (e, t) {
                    e instanceof $Reader || (e = $Reader.create(e));
                    for (var r = void 0 === t ? e.len : e.pos + t, o = new $root.limitsendgift.UiInfo(); e.pos < r;) {
                        var n = e.uint32();
                        switch (n >>> 3) {
                            case 1: o.giftNo = e.int32(); break;
                            case 2: o.etime = e.int32(); break;
                            case 3: (o.take_reward && o.take_reward.length || (o.take_reward = [])) && o.take_reward.push(e.int32()); break;
                            default: e.skipType(7 & n);
                        }
                    }
                    return o;
                };
                return t;
            })();

            /** S2c_MainUi { ui_info: UiInfo[] } */
            e.S2c_MainUi = (function () {
                var t = ctor();
                t.prototype.ui_info = $util.emptyArray;
                t.encode = function (e, t) {
                    t = t || $Writer.create();
                    if (null != e.ui_info && e.ui_info.length)
                        for (var r = 0; r < e.ui_info.length; ++r)
                            $root.limitsendgift.UiInfo.encode(e.ui_info[r], t.uint32(10).fork()).ldelim();
                    return t;
                };
                t.decode = function (e, t) {
                    e instanceof $Reader || (e = $Reader.create(e));
                    for (var r = void 0 === t ? e.len : e.pos + t, o = new $root.limitsendgift.S2c_MainUi(); e.pos < r;) {
                        var n = e.uint32();
                        switch (n >>> 3) {
                            case 1: o.ui_info && o.ui_info.length || (o.ui_info = []), o.ui_info.push($root.limitsendgift.UiInfo.decode(e, e.uint32())); break;
                            default: e.skipType(7 & n);
                        }
                    }
                    return o;
                };
                return t;
            })();

            return e;
        }();
        console.log('[ProtoStubs] восстановлен неймспейс limitsendgift (3217/3218/3219)');
    } catch (err) {
        console.error('[ProtoStubs] ошибка восстановления limitsendgift:', err);
    }
})();
