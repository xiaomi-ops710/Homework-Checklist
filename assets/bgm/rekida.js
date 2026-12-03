/* =============================================================================
 * 歴打 -REKIDA- Grand Orchestral Procedural BGM (Web Audio, plain ES2015 script)
 *
 *   window.KOSA_BGM.rekida.create(ctx, dest) -> player
 *     player.play(i)          start track i (0-based); loops until stop() or play()
 *     player.stop()           fade out 0.3s, stop scheduling, disconnect nodes
 *     player.setVolume(v)     output gain 0..1
 *     player.setIntensity(lv) 0=通常 / 1=15連撃以上 / 2=開眼フィーバー動的強化
 *     player.index            current track index or -1
 *     player.analyser         AnalyserNode (fftSize 256) carrying the output
 *
 *   Tracks:
 *     0 = 雅（平安の大合奏）   — 原曲64ステップ完全継承＋笙和声・弦楽・篳篥・琵琶・箏滝流し・梵鐘
 *     1 = 陣（合戦絵巻）       — 原曲64ステップ完全継承＋動低音・薩摩琵琶・篠笛倍音・金管・弦楽・陣太鼓
 *     2 = 暁（維新疾走）       — 原曲64ステップ完全継承＋和洋折衷シンフォニー・金管・三味線・箏滝流し
 *     3 = 桜（幻想夜想曲）     — 月夜の尺八・十三絃箏・神楽鈴・和弦楽の静謐曲
 *
 *   iPad 第10世代向け軽量設計:
 *     - 5方向共有ステレオパンバス＋共有残響/ディレイセンド（毎ノートのノード生成を半減）
 *     - 優先度付き同時発音制限＋終了時の即時ノード切断
 *     - 温かみのある帯域制限 1.55s ホール残響＋WaveShaper軽量化
 * ========================================================================== */
(function (global) {
    'use strict';

    global.KOSA_BGM = global.KOSA_BGM || {};

    var STEP = 0.165;            // 8分音符グリッド（約182BPM）: 元の歴打と完全一致
    var STEPS = 64;              // 1周 64ステップ（約10.56秒）× 2周128ステップ大循環構成
    var TICK_MS = 25;
    var AHEAD = 0.14;
    var FADE_STOP = 0.3;
    var FADE_SWITCH = 0.25;
    var FADE_IN = 0.24;
    // 同時発音上限（iPad A14 で余裕を持って音割れ・音飛びゼロに保つ優先度制限）
    var LIMIT = { 0: 30, 1: 42, 2: 56 }; // 0=持続音・鈴・装飾, 1=ハモり・副打楽器, 2=主旋律・低音・主太鼓
    var NOTE_SEMI = { C: 0, D: 2, E: 4, F: 5, G: 7, A: 9, B: 11 };

    function clamp(x, lo, hi) { return x < lo ? lo : (x > hi ? hi : x); }
    function mtof(m) { return 440 * Math.pow(2, (m - 69) / 12); }
    function noteMidi(name) {
        var m = /^([A-G])(b?)(\d)$/.exec(name);
        return (parseInt(m[3], 10) + 1) * 12 + NOTE_SEMI[m[1]] - (m[2] ? 1 : 0);
    }
    function seq(s) {
        return s.trim().split(/\s+/).map(function (tok) {
            return tok === '-' ? null : noteMidi(tok);
        });
    }
    function disconnectQuiet(node) {
        try { node.disconnect(); } catch (e) { /* already detached */ }
    }

    /* ---------------------------------------------------------------------
     * 原曲64ステップ旋律テーブル（添付 rekida.js から1音も変えず完全継承）
     * ------------------------------------------------------------------- */
    // 雅：十三絃箏（主旋律）
    var T_MIYABI_KOTO = seq(
        'D4 A4 Bb4 A4 G4 Eb4 D4 A3 ' +
        'D4 G4 A4 D5 Bb4 A4 G4 Eb4 ' +
        'G3 D4 G4 A4 Bb4 D5 A4 G4 ' +
        'Eb4 G4 A4 C5 A4 G4 E4 D4 ' +
        'D4 A4 D5 Eb5 D5 Bb4 A4 G4 ' +
        'Eb4 G4 A4 D5 E5 D5 A4 G4 ' +
        'Bb4 A4 G4 Eb4 D4 G4 A4 Bb4 ' +
        'A4 G4 Eb4 D4 A3 D4 D5 -');
    // 雅：篠笛・尺八の掛け合い
    var T_MIYABI_FUE = seq(
        'A5 - - Bb5 A5 - G5 - ' +
        'D5 - Eb5 - G5 - - - ' +
        'Bb5 - A5 - G5 - D5 G5 ' +
        'A5 - - C6 A5 - - - ' +
        'D6 - Bb5 D6 Bb5 - A5 - ' +
        'G5 A5 Bb5 - A5 - G5 - ' +
        'D5 - Eb5 G5 A5 - G5 Eb5 ' +
        'D5 - - - A4 - D5 -');
    // 雅：十七絃バス箏
    var T_MIYABI_BASS = seq(
        'D3 - - - G2 - A2 - ' +
        'D3 - - - Bb2 - A2 - ' +
        'G2 - D3 - G3 - F3 - ' +
        'Eb3 - C3 - A2 - D3 - ' +
        'D2 - D3 - Bb2 - G2 - ' +
        'Eb3 - F3 - A2 - A3 - ' +
        'G2 - Eb3 - D3 - Bb2 - ' +
        'A2 - G2 - D2 - D3 -');

    // 陣：津軽三味線（主旋律）
    var T_JIN_SHAMISEN = seq(
        'D4 D4 Eb4 D4 G4 Eb4 D4 A3 ' +
        'D4 Eb4 G4 A4 Bb4 A4 G4 Eb4 ' +
        'G4 G4 A4 Bb4 A4 G4 Eb4 D4 ' +
        'Eb4 D4 C4 D4 Eb4 G4 A4 A3 ' +
        'D5 D5 Eb5 D5 Bb4 A4 G4 A4 ' +
        'Bb4 D5 C5 Bb4 A4 G4 Eb4 D4 ' +
        'G4 A4 Bb4 D5 Eb5 D5 Bb4 A4 ' +
        'G4 Eb4 D4 Eb4 D4 A3 D4 D5');
    // 陣：尺八（力強い主旋律）
    var T_JIN_SHAKU = seq(
        '- - - - A4 - Bb4 A4 ' +
        'G4 - - - D5 - A4 - ' +
        'Bb4 - D5 - Eb5 D5 Bb4 - ' +
        'A4 - G4 - A4 - - - ' +
        'D5 - F5 - Eb5 - D5 - ' +
        'Bb4 - C5 - A4 - - - ' +
        'G5 - F5 - Eb5 - D5 - ' +
        'Bb4 A4 G4 - D5 - - -');

    // 暁：篠笛（主旋律）
    var T_AK_MELODY = seq(
        'D5 - E5 G5 A5 - G5 E5 ' +
        'D5 - A4 B4 D5 - - - ' +
        'E5 - G5 A5 B5 - A5 G5 ' +
        'E5 - D5 E5 G5 - A5 - ' +
        'D6 - B5 A5 G5 - E5 G5 ' +
        'A5 - G5 E5 D5 - A4 - ' +
        'E5 G5 A5 - B5 A5 G5 E5 ' +
        'D5 - E5 - D5 - - -');
    // 暁：ヨナ抜き音階の箏
    var T_AK_KOTO = seq(
        'D4 G4 A4 D5 B4 G4 D4 A3 ' +
        'E4 G4 A4 E5 D5 A4 G4 E4 ' +
        'D4 A4 D5 E5 G4 B4 D5 G5 ' +
        'E4 A4 D5 E5 A4 E5 G5 A5 ' +
        'G4 B4 D5 G5 E4 G4 A4 E5 ' +
        'D4 F4 A4 D5 B4 D5 G4 D4 ' +
        'E4 G4 A4 D5 G4 B4 D5 E5 ' +
        'D4 A4 D5 A4 D4 A3 D4 -');

    /* ---------------------------------------------------------------------
     * 豪華化用の補強パート（和声進行・動低音・対旋律・4曲目『桜』）
     * ------------------------------------------------------------------- */
    // 雅：8小節和声進行（各小節頭・T_MIYABI_BASSと完全調和）
    var C_MIYABI = [
        [62, 69, 74, 81], // Bar 0: Dm(open)
        [62, 67, 69, 74], // Bar 1: Dsus4
        [55, 62, 70, 74], // Bar 2: Gm9
        [55, 60, 67, 69], // Bar 3: Csus/A
        [62, 69, 74, 79], // Bar 4: Dm11
        [55, 62, 69, 74], // Bar 5: Eb-A suspension
        [55, 62, 67, 70], // Bar 6: Gm
        [57, 62, 69, 74]  // Bar 7: A-Dm
    ];
    // 雅：篳篥（ひちりき）の温かな対旋律（急・結で笛の下を彩る）
    var T_MIYABI_HICHI = seq(
        'D4 - - - G4 - A4 - ' +
        'A4 - Bb4 - D5 - - - ' +
        'G4 - A4 - Bb4 - A4 - ' +
        'G4 - - - E4 - D4 - ' +
        'A4 - G4 - Bb4 - A4 - ' +
        'Eb4 - G4 - A4 - G4 - ' +
        'G4 - A4 - Bb4 - A4 G4 ' +
        'A4 - G4 - D4 - - -');
    var GLISS_MIYABI = [62, 63, 67, 69, 70, 74, 79, 81];

    // 陣：躍動する十七絃バス箏＆薩摩琵琶ルート進行
    var T_JIN_BASS = seq(
        'D2 - - - G2 - D2 - ' +
        'D2 - G2 - Bb2 - A2 - ' +
        'G2 - - - Bb2 - G2 - ' +
        'Eb2 - C2 - A2 - A2 - ' +
        'D2 - - - Bb2 - G2 - ' +
        'Bb2 - C3 - A2 - G2 - ' +
        'G2 - Bb2 - Eb2 - A2 - ' +
        'G2 - Eb2 - D2 - D2 -');
    var C_JIN = [
        [50, 57, 62],     // Bar 0: D5
        [50, 57, 67],     // Bar 1: D/G
        [55, 62, 67],     // Bar 2: G5
        [51, 58, 63],     // Bar 3: Eb5 -> A
        [50, 57, 62, 69], // Bar 4: D power
        [58, 65, 70],     // Bar 5: Bb5
        [55, 62, 67, 70], // Bar 6: Gm
        [57, 64, 69]      // Bar 7: A5 -> D
    ];
    var GLISS_JIN = [62, 63, 67, 69, 70, 74, 75, 81];

    // 暁：動くベースライン＆ヨナ抜き長調に完璧調和する和洋コード進行
    var T_AK_BASS = seq(
        'D2 - - - G2 - A2 - ' +
        'E2 - - - A2 - E2 - ' +
        'D2 - A2 - G2 - B2 - ' +
        'E2 - A2 - A2 - A2 - ' +
        'G2 - B2 - E2 - A2 - ' +
        'D2 - A2 - G2 - D2 - ' +
        'E2 - A2 - G2 - B2 - ' +
        'D2 - A2 - D2 - D2 -');
    var C_AK = [
        [62, 69, 76, 81], // Bar 0: Dadd9
        [64, 71, 76, 79], // Bar 1: Em7
        [62, 69, 74, 79], // Bar 2: D/G
        [64, 69, 76, 81], // Bar 3: A7sus4
        [55, 62, 71, 74], // Bar 4: Gmaj
        [62, 69, 74, 81], // Bar 5: D5
        [64, 71, 74, 79], // Bar 6: Em7
        [57, 64, 74, 81]  // Bar 7: A-D
    ];
    var GLISS_AK = [62, 64, 67, 69, 71, 74, 76, 81];

    // 4曲目『桜 ― 幻想夜想曲』（64ステップ・ゆったりとした月夜の和風幻想曲）
    var T_SAKURA_KOTO = seq(
        'D4 - A4 - D5 - Eb5 - ' +
        'G5 - Eb5 - D5 - A4 - ' +
        'Bb3 - F4 - Bb4 - D5 - ' +
        'Eb5 - D5 - Bb4 - A4 - ' +
        'G4 - D5 - G5 - A5 - ' +
        'Bb5 - A5 - G5 - D5 - ' +
        'Eb4 - Bb4 - D5 - G5 - ' +
        'A4 - Eb5 - D5 - A4 -');
    var T_SAKURA_LEAD = seq(
        'A4 - - - A4 - - - ' +
        'Bb4 - - - - - - - ' +
        'A4 - - - A4 - - - ' +
        'Bb4 - - - - - - - ' +
        'A4 - Bb4 - D5 - Bb4 - ' +
        'A4 - G4 - Eb4 - - - ' +
        'D4 - Eb4 - G4 - A4 - ' +
        'G4 - Eb4 - D4 - - -');
    var T_SAKURA_BASS = seq(
        'D2 - - - - - A2 - ' +
        'D2 - - - - - - - ' +
        'Bb2 - - - - - F2 - ' +
        'Bb2 - - - - - - - ' +
        'G2 - - - - - D2 - ' +
        'Eb2 - - - - - - - ' +
        'Eb2 - - - G2 - - - ' +
        'A2 - - - D2 - - -');
    var C_SAKURA = [
        [62, 69, 75, 81],
        [62, 69, 74, 79],
        [58, 65, 74, 79],
        [58, 65, 70, 75],
        [55, 62, 70, 74],
        [51, 58, 67, 74],
        [51, 58, 67, 70],
        [57, 62, 69, 74]
    ];
    var GLISS_SAKURA = [62, 63, 67, 69, 70, 74, 81];

    /* ---------------------------------------------------------------------
     * 共有バッファ（ノイズ・飽和カーブ・温かみのある1.55sホール残響）
     * ------------------------------------------------------------------- */
    function makeNoise(ctx) {
        var sr = ctx.sampleRate;
        var buf = ctx.createBuffer(1, sr, sr);
        var d = buf.getChannelData(0);
        var b0 = 0, b1 = 0;
        for (var i = 0; i < d.length; i++) {
            var w = Math.random() * 2 - 1;
            b0 = 0.96 * b0 + w * 0.22;
            b1 = 0.72 * b1 + w * 0.45;
            d[i] = clamp((w * 0.55 + b0 * 0.35 + b1 * 0.25), -1, 1);
        }
        return buf;
    }

    function makeCurve(k) {
        var n = 512, c = new Float32Array(n);
        for (var i = 0; i < n; i++) {
            var x = (i * 2) / (n - 1) - 1;
            c[i] = Math.tanh(k * x) / Math.tanh(k);
        }
        return c;
    }

    // iPad負荷を抑えつつ艶やかな1.55秒ステレオホール残響（高域自然減衰付き）
    function makeImpulse(ctx) {
        var sr = ctx.sampleRate;
        var len = Math.floor(sr * 1.55);
        var buf = ctx.createBuffer(2, len, sr);
        var taps = [0.011, 0.019, 0.031, 0.047];
        for (var ch = 0; ch < 2; ch++) {
            var d = buf.getChannelData(ch);
            var lp = 0;
            for (var i = 0; i < len; i++) {
                var frac = i / len;
                var w = Math.random() * 2 - 1;
                var alpha = 0.28 * (1 - frac * 0.7) + 0.06;
                lp += alpha * (w - lp);
                d[i] = lp * Math.pow(1 - frac, 2.55) * 0.54;
            }
            for (var k = 0; k < taps.length; k++) {
                var at = Math.floor(taps[k] * sr * (ch ? 1.07 : 1));
                if (at < len) d[at] += (ch ? -0.45 : 0.45) * (0.58 - k * 0.1);
            }
        }
        return buf;
    }

    function releaseRec(p, S, rec) {
        if (rec.done) return;
        rec.done = true;
        p._voices = Math.max(0, p._voices - rec.n);
        S.voices.delete(rec);
        for (var i = 0; i < rec.nodes.length; i++) disconnectQuiet(rec.nodes[i]);
    }

    /* ---------------------------------------------------------------------
     * 1セッション分の13種和楽器＆管弦楽発音API
     *   - 5方向共有パンバス（L, ML, C, MR, R）により毎ノートのノード生成を劇的に削減
     * ------------------------------------------------------------------- */
    function makeApi(p, S) {
        var ctx = p._ctx;

        function allow(n, prio) { return p._voices + n <= LIMIT[prio]; }

        function mkOsc(type, freq, t) {
            var o = ctx.createOscillator();
            o.type = type;
            o.frequency.setValueAtTime(freq, t);
            o.start(t);
            return o;
        }

        function noiseSrc(t) {
            var s = ctx.createBufferSource();
            s.buffer = p._noise;
            s.loop = true;
            s.start(t, Math.random() * 0.7);
            return s;
        }

        // pan (-1..1) を最も近い共有パンバス (0..4) へ割り当て
        function pickPanBus(pan) {
            if (pan <= -0.42) return S.panBuses[0];
            if (pan <= -0.14) return S.panBuses[1];
            if (pan < 0.14)   return S.panBuses[2];
            if (pan < 0.42)   return S.panBuses[3];
            return S.panBuses[4];
        }

        function outNode(head, nodes, pan, revSend, dlySend) {
            nodes.push(head);
            var pb = pickPanBus(pan);
            head.connect(pb.dry);
            if (revSend > 0.35) head.connect(pb.wetHi);
            else if (revSend > 0) head.connect(pb.wetLo);
            if (dlySend && p._delayIn) head.connect(pb.dly);
        }

        function track(srcs, nodes, t1) {
            var rec = {
                srcs: srcs,
                nodes: nodes.concat(srcs),
                n: srcs.length,
                t1: t1,
                done: false
            };
            p._voices += rec.n;
            S.voices.add(rec);
            srcs[0].onended = function () { releaseRec(p, S, rec); };
            for (var i = 0; i < srcs.length; i++) {
                try { srcs[i].stop(t1); } catch (e) { /* ignore */ }
            }
        }

        // 1. 十三絃箏＆十七絃バス箏（爪弾きピッチベンド＋二重弦デチューン＋温かい胴鳴り）
        function koto(midi, t, dur, vel, pan, send, prio, isBass) {
            if (!allow(2, prio)) return;
            var f = mtof(midi);
            var t1 = t + dur + 0.04;
            var lp = ctx.createBiquadFilter();
            lp.type = 'lowpass';
            lp.Q.value = isBass ? 0.6 : 1.0;
            lp.frequency.setValueAtTime(clamp(f * (isBass ? 6.5 : 9.5), 420, 9200), t);
            lp.frequency.exponentialRampToValueAtTime(clamp(f * (isBass ? 1.5 : 2.1), 160, 3800), t + Math.min(0.38, dur));

            var env = ctx.createGain();
            env.gain.setValueAtTime(0.0001, t);
            env.gain.exponentialRampToValueAtTime(vel, t + (isBass ? 0.008 : 0.004));
            env.gain.exponentialRampToValueAtTime(0.0001, t + dur);

            var o1 = mkOsc(isBass ? 'triangle' : 'sawtooth', f * (isBass ? 1.0 : 1.005), t);
            if (!isBass) o1.frequency.exponentialRampToValueAtTime(f, t + 0.025);
            var o2 = mkOsc(isBass ? 'sine' : 'sawtooth', isBass ? f * 0.5 : f, t);
            if (!isBass) o2.detune.setValueAtTime(7.5, t);

            o1.connect(lp);
            o2.connect(lp);
            lp.connect(env);
            outNode(env, [lp], pan, send, !isBass && send >= 0.25);
            track([o1, o2], [lp, env], t1);
        }

        // 2. 箏グリッサンド（滝流しアルペジオ）
        function gliss(midis, t, stepSec, vel, prio) {
            for (var i = 0; i < midis.length; i++) {
                var pan = -0.58 + (1.16 * i) / Math.max(1, midis.length - 1);
                koto(midis[i], t + i * stepSec, 0.55, vel * (0.82 + i * 0.03), pan, 0.42, prio, false);
            }
        }

        // 3. 津軽三味線（撥ノイズ＋サワリ飽和＋軽量設計）
        function shamisen(midi, t, dur, vel, pan, send, prio) {
            if (!allow(3, prio)) return;
            var f = mtof(midi);
            var t1 = t + dur + 0.03;
            var o1 = mkOsc('sawtooth', f * 1.012, t);
            o1.frequency.exponentialRampToValueAtTime(f, t + 0.016);
            var o2 = mkOsc('square', f, t);
            var g2 = ctx.createGain();
            g2.gain.value = 0.34;
            var sh = ctx.createWaveShaper();
            sh.curve = p._curve;
            sh.oversample = 'none'; // 後段LPあり：iPad DSP負荷を半減しつつサワリの艶を維持
            var lp = ctx.createBiquadFilter();
            lp.type = 'lowpass';
            lp.Q.value = 1.3;
            lp.frequency.setValueAtTime(clamp(f * 11, 800, 6800), t);
            lp.frequency.exponentialRampToValueAtTime(clamp(f * 2.8, 380, 2900), t + Math.min(0.2, dur));
            var env = ctx.createGain();
            env.gain.setValueAtTime(0.0001, t);
            env.gain.exponentialRampToValueAtTime(vel, t + 0.002);
            env.gain.exponentialRampToValueAtTime(0.0001, t + dur);

            o1.connect(sh);
            o2.connect(g2); g2.connect(sh);
            sh.connect(lp); lp.connect(env);

            var ns = noiseSrc(t);
            var nb = ctx.createBiquadFilter();
            nb.type = 'bandpass';
            nb.frequency.value = 3200;
            nb.Q.value = 0.9;
            var ng = ctx.createGain();
            ng.gain.setValueAtTime(vel * 0.55, t);
            ng.gain.exponentialRampToValueAtTime(0.0001, t + 0.024);
            ns.connect(nb); nb.connect(ng); ng.connect(env);

            var nodes = [sh, g2, lp, nb, ng];
            outNode(env, nodes, pan, send, false);
            track([o1, o2, ns], nodes, t1);
        }

        // 4. 薩摩琵琶（劇的な五度・オクターブ掻き鳴らし）
        function biwa(rootMidi, t, dur, vel, pan, prio) {
            if (!allow(3, prio)) return;
            var intervals = [0, 7, 12];
            var lp = ctx.createBiquadFilter();
            lp.type = 'lowpass';
            lp.Q.value = 1.5;
            lp.frequency.setValueAtTime(3600, t);
            lp.frequency.exponentialRampToValueAtTime(520, t + dur);
            var sh = ctx.createWaveShaper();
            sh.curve = p._curve;
            sh.oversample = 'none';
            var env = ctx.createGain();
            env.gain.setValueAtTime(0.0001, t);
            env.gain.exponentialRampToValueAtTime(vel, t + 0.005);
            env.gain.exponentialRampToValueAtTime(0.0001, t + dur);
            sh.connect(lp); lp.connect(env);

            var srcs = [];
            for (var i = 0; i < intervals.length; i++) {
                var f = mtof(rootMidi + intervals[i]);
                var o = mkOsc('sawtooth', f * 0.96, t + i * 0.012);
                o.frequency.exponentialRampToValueAtTime(f, t + i * 0.012 + 0.04);
                o.connect(sh);
                srcs.push(o);
            }
            var nodes = [sh, lp];
            outNode(env, nodes, pan, 0.4, false);
            track(srcs, nodes, t + dur + 0.05);
        }

        // 5. 尺八・篠笛（遅延ビブラート＋尺八メリしゃくり＋息遣い）
        function fue(midi, t, dur, vel, pan, send, prio, shaku) {
            if (!allow(4, prio)) return;
            var f = mtof(midi);
            var atk = shaku ? 0.068 : 0.032;
            var rel = 0.095;
            var t1 = t + dur + rel + 0.02;
            var o = mkOsc('sine', shaku ? f * 0.965 : f * 0.994, t);
            o.frequency.exponentialRampToValueAtTime(f, t + (shaku ? 0.075 : 0.03));
            var o2 = mkOsc('sine', f * 2, t);
            var g2 = ctx.createGain();
            g2.gain.value = shaku ? 0.16 : 0.12;

            var lfo = mkOsc('sine', shaku ? 4.9 : 5.7, t);
            var lfoG = ctx.createGain();
            lfoG.gain.setValueAtTime(0, t);
            lfoG.gain.linearRampToValueAtTime(f * (shaku ? 0.016 : 0.009), t + (shaku ? 0.28 : 0.18));
            lfo.connect(lfoG);
            lfoG.connect(o.frequency);

            var env = ctx.createGain();
            env.gain.setValueAtTime(0.0001, t);
            env.gain.linearRampToValueAtTime(vel, t + atk);
            env.gain.setValueAtTime(vel * 0.92, t + dur);
            env.gain.exponentialRampToValueAtTime(0.0001, t + dur + rel);
            o.connect(env);
            o2.connect(g2); g2.connect(env);

            var ns = noiseSrc(t);
            var bp = ctx.createBiquadFilter();
            bp.type = 'bandpass';
            bp.frequency.value = clamp(f * 2.4, 800, 8200);
            bp.Q.value = 1.3;
            var ng = ctx.createGain();
            ng.gain.setValueAtTime(0.0001, t);
            ng.gain.linearRampToValueAtTime(vel * (shaku ? 0.44 : 0.18), t + atk);
            ng.gain.exponentialRampToValueAtTime(0.0001, t + dur);
            ns.connect(bp); bp.connect(ng); ng.connect(env);

            var nodes = [lfoG, g2, bp, ng];
            outNode(env, nodes, pan, send, !shaku);
            track([o, o2, lfo, ns], nodes, t1);
        }

        // 6. 篳篥（ひちりき：温かな複簧管の対旋律）
        function hichiriki(midi, t, dur, vel, pan, prio) {
            if (!allow(1, prio)) return;
            var f = mtof(midi);
            var t1 = t + dur + 0.08;
            var o = mkOsc('sawtooth', f * 0.985, t);
            o.frequency.exponentialRampToValueAtTime(f, t + 0.06);
            var bp = ctx.createBiquadFilter();
            bp.type = 'peaking';
            bp.frequency.value = 1150;
            bp.Q.value = 2.2;
            bp.gain.value = 5.5;
            var lp = ctx.createBiquadFilter();
            lp.type = 'lowpass';
            lp.frequency.value = 1850;
            var env = ctx.createGain();
            env.gain.setValueAtTime(0.0001, t);
            env.gain.linearRampToValueAtTime(vel, t + 0.07);
            env.gain.setValueAtTime(vel * 0.85, t + dur);
            env.gain.exponentialRampToValueAtTime(0.0001, t + dur + 0.07);
            o.connect(bp); bp.connect(lp); lp.connect(env);
            outNode(env, [bp, lp], pan, 0.42, false);
            track([o], [bp, lp, env], t1);
        }

        // 7. 笙（しょう：合竹クラスター和音 — 1ノード群に集約して軽量＆荘厳）
        function sho(midis, t, dur, vel, pan, prio) {
            var n = midis.length;
            if (!allow(n, prio)) return;
            var t1 = t + dur + 0.55;
            var lp = ctx.createBiquadFilter();
            lp.type = 'lowpass';
            lp.frequency.value = 2600;
            var env = ctx.createGain();
            env.gain.setValueAtTime(0.0001, t);
            env.gain.linearRampToValueAtTime(vel, t + 0.28);
            env.gain.setValueAtTime(vel * 0.92, t + dur);
            env.gain.exponentialRampToValueAtTime(0.0001, t + dur + 0.5);
            lp.connect(env);

            var srcs = [];
            for (var k = 0; k < n; k++) {
                var o = mkOsc(k % 2 === 0 ? 'triangle' : 'sawtooth', mtof(midis[k]) * (1 + (k - 1.5) * 0.0012), t);
                o.connect(lp);
                srcs.push(o);
            }
            outNode(env, [lp], pan, 0.55, false);
            track(srcs, [lp, env], t1);
        }

        // 8. 和弦楽アンサンブル（映画音楽級のステレオ弦楽パッド）
        function strings(midis, t, dur, vel, prio) {
            var n = midis.length;
            if (!allow(n, prio)) return;
            var t1 = t + dur + 0.45;
            var lp = ctx.createBiquadFilter();
            lp.type = 'lowpass';
            lp.frequency.setValueAtTime(1250, t);
            lp.frequency.linearRampToValueAtTime(2150, t + dur * 0.48);
            lp.frequency.linearRampToValueAtTime(1100, t + dur + 0.4);
            var env = ctx.createGain();
            env.gain.setValueAtTime(0.0001, t);
            env.gain.linearRampToValueAtTime(vel, t + Math.min(0.32, dur * 0.35));
            env.gain.setValueAtTime(vel * 0.88, t + dur);
            env.gain.exponentialRampToValueAtTime(0.0001, t + dur + 0.42);
            lp.connect(env);

            var srcs = [];
            for (var k = 0; k < n; k++) {
                var f = mtof(midis[k]);
                var o = mkOsc('sawtooth', f * (k % 2 === 0 ? 0.9975 : 1.0025), t);
                o.connect(lp);
                srcs.push(o);
            }
            outNode(env, [lp], 0, 0.48, false);
            track(srcs, [lp, env], t1);
        }

        // 9. 金管・ホルンファンファーレ（合戦・明治維新の壮大な厚み）
        function brass(midis, t, dur, vel, pan, prio) {
            var n = midis.length;
            if (!allow(n, prio)) return;
            var t1 = t + dur + 0.14;
            var lp = ctx.createBiquadFilter();
            lp.type = 'lowpass';
            lp.frequency.setValueAtTime(480, t);
            lp.frequency.exponentialRampToValueAtTime(2200, t + 0.11);
            lp.frequency.exponentialRampToValueAtTime(920, t + dur);
            var env = ctx.createGain();
            env.gain.setValueAtTime(0.0001, t);
            env.gain.linearRampToValueAtTime(vel, t + 0.065);
            env.gain.setValueAtTime(vel * 0.84, t + dur);
            env.gain.exponentialRampToValueAtTime(0.0001, t + dur + 0.12);
            lp.connect(env);

            var srcs = [];
            for (var k = 0; k < n; k++) {
                var o = mkOsc('sawtooth', mtof(midis[k]), t);
                o.connect(lp);
                srcs.push(o);
            }
            outNode(env, [lp], pan, 0.4, false);
            track(srcs, [lp, env], t1);
        }

        // 10. 梵鐘（壮大な余韻を持つお寺の鐘）
        function bonsho(midi, t, vel, prio) {
            if (!allow(3, prio)) return;
            var f = mtof(midi);
            var dur = 2.2;
            var env = ctx.createGain();
            env.gain.setValueAtTime(0.0001, t);
            env.gain.linearRampToValueAtTime(vel, t + 0.015);
            env.gain.exponentialRampToValueAtTime(0.0001, t + dur);
            var o1 = mkOsc('sine', f, t);
            var o2 = mkOsc('sine', f * 2.004, t);
            var o3 = mkOsc('sine', f * 2.756, t);
            var g2 = ctx.createGain(); g2.gain.value = 0.45;
            var g3 = ctx.createGain(); g3.gain.value = 0.22;
            o1.connect(env);
            o2.connect(g2); g2.connect(env);
            o3.connect(g3); g3.connect(env);
            outNode(env, [g2, g3], -0.25, 0.58, false);
            track([o1, o2, o3], [g2, g3, env], t + dur + 0.05);
        }

        // 11. 和太鼓・締太鼓・小鼓・大鼓・摺鉦・拍子木・神楽鈴
        function taiko(kind, t, vel, pan, prio) {
            var big = kind === 'odon';
            var need = (kind === 'pon' || kind === 'ten' || kind === 'chon') ? 1 : (kind === 'don' || big) ? 3 : 2;
            if (!allow(need, prio)) return;
            var env = ctx.createGain();
            var srcs = [];
            var nodes = [];
            var t1;
            var send = 0.2;

            if (kind === 'don' || big) {
                var dur = big ? 0.42 : 0.25;
                t1 = t + dur + 0.03;
                env.gain.setValueAtTime(vel * (big ? 1.48 : 1.15), t);
                env.gain.exponentialRampToValueAtTime(0.0001, t + dur);
                var o1 = mkOsc('sine', big ? 132 : 152, t);
                o1.frequency.exponentialRampToValueAtTime(42, t + (big ? 0.3 : 0.2));
                var o2 = mkOsc('sine', 295, t);
                o2.frequency.exponentialRampToValueAtTime(84, t + 0.12);
                var g2 = ctx.createGain(); g2.gain.value = 0.3;
                o1.connect(env); o2.connect(g2); g2.connect(env);
                var ns = noiseSrc(t);
                var nf = ctx.createBiquadFilter();
                nf.type = 'lowpass'; nf.frequency.value = 680;
                var ng = ctx.createGain();
                ng.gain.setValueAtTime(vel * 0.52, t);
                ng.gain.exponentialRampToValueAtTime(0.0001, t + 0.032);
                ns.connect(nf); nf.connect(ng); ng.connect(env);
                srcs = [o1, o2, ns];
                nodes = [g2, nf, ng];
                send = big ? 0.4 : 0.2;
            } else if (kind === 'ten') {
                // 締太鼓（締まりのある高音胴打ち）
                t1 = t + 0.12;
                env.gain.setValueAtTime(vel * 0.9, t);
                env.gain.exponentialRampToValueAtTime(0.0001, t + 0.1);
                var to = mkOsc('triangle', 345, t);
                to.frequency.exponentialRampToValueAtTime(148, t + 0.085);
                to.connect(env);
                srcs = [to];
                send = 0.2;
            } else if (kind === 'ka') {
                t1 = t + 0.07;
                env.gain.setValueAtTime(vel * 0.75, t);
                env.gain.exponentialRampToValueAtTime(0.0001, t + 0.05);
                var ko = mkOsc('triangle', 660, t);
                ko.frequency.exponentialRampToValueAtTime(195, t + 0.045);
                var kn = noiseSrc(t);
                var kb = ctx.createBiquadFilter();
                kb.type = 'bandpass'; kb.frequency.value = 3600; kb.Q.value = 2;
                var kg = ctx.createGain();
                kg.gain.setValueAtTime(vel * 0.4, t);
                kg.gain.exponentialRampToValueAtTime(0.0001, t + 0.02);
                kn.connect(kb); kb.connect(kg); kg.connect(env); ko.connect(env);
                srcs = [ko, kn];
                nodes = [kb, kg];
                send = 0.15;
            } else if (kind === 'pon') {
                t1 = t + 0.17;
                env.gain.setValueAtTime(vel * 0.82, t);
                env.gain.exponentialRampToValueAtTime(0.0001, t + 0.15);
                var po = mkOsc('sine', 285, t);
                po.frequency.exponentialRampToValueAtTime(385, t + 0.04);
                po.frequency.exponentialRampToValueAtTime(228, t + 0.14);
                po.connect(env);
                srcs = [po];
                send = 0.22;
            } else if (kind === 'chon') {
                // 大鼓（能楽の乾いた高音打撃）
                t1 = t + 0.07;
                env.gain.setValueAtTime(vel * 0.65, t);
                env.gain.exponentialRampToValueAtTime(0.0001, t + 0.058);
                var co = mkOsc('triangle', 960, t);
                co.frequency.exponentialRampToValueAtTime(420, t + 0.05);
                co.connect(env);
                srcs = [co];
                send = 0.2;
            } else if (kind === 'kane') {
                t1 = t + 0.1;
                env.gain.setValueAtTime(vel * 0.28, t);
                env.gain.exponentialRampToValueAtTime(0.0001, t + 0.085);
                var ka1 = mkOsc('sine', 1760, t);
                var ka2 = mkOsc('sine', 2637, t);
                var kg2 = ctx.createGain(); kg2.gain.value = 0.6;
                ka1.connect(env); ka2.connect(kg2); kg2.connect(env);
                srcs = [ka1, ka2];
                nodes = [kg2];
                send = 0.32;
            } else if (kind === 'hyoshi') {
                t1 = t + 0.09;
                env.gain.setValueAtTime(vel, t);
                env.gain.exponentialRampToValueAtTime(0.0001, t + 0.07);
                var h1 = mkOsc('triangle', 1900, t);
                var h2 = mkOsc('triangle', 2400, t);
                var hg = ctx.createGain(); hg.gain.value = 0.5;
                h1.connect(env); h2.connect(hg); hg.connect(env);
                srcs = [h1, h2];
                nodes = [hg];
                send = 0.22;
            } else { // suzu（神楽鈴）
                t1 = t + 1.1;
                env.gain.setValueAtTime(vel, t);
                env.gain.exponentialRampToValueAtTime(0.0001, t + 1.0);
                var s1 = mkOsc('sine', 2637, t);
                var s2 = mkOsc('sine', 3951, t);
                var sg = ctx.createGain(); sg.gain.value = 0.35;
                s1.connect(env); s2.connect(sg); sg.connect(env);
                srcs = [s1, s2];
                nodes = [sg];
                send = 0.5;
            }
            outNode(env, nodes, pan, send, false);
            track(srcs, nodes, t1);
        }

        function roll(t, dur, n, vel, pan, prio) {
            for (var k = 0; k < n; k++) {
                taiko(k === n - 1 ? 'don' : 'ten', t + dur * k / n, vel * (0.62 + 0.38 * k / Math.max(1, n - 1)), pan, prio);
            }
        }

        return {
            koto: koto, gliss: gliss, shamisen: shamisen, biwa: biwa,
            fue: fue, hichiriki: hichiriki, sho: sho, strings: strings,
            brass: brass, bonsho: bonsho, taiko: taiko, roll: roll
        };
    }

    /* ---------------------------------------------------------------------
     * 4曲のステップ譜（原曲64ステップを核に、2周目クライマックス＆フィーバー連動）
     *   idx: 0..63 / loopNum: 0(1周目) or 1(2周目・大合奏極) / lv: 0|1|2
     * ------------------------------------------------------------------- */

    // Track 0: 雅（平安の大合奏）— 原曲T_MIYABI_*完全継承＋笙和声・弦楽・篳篥・琵琶・箏滝流し・梵鐘
    function stepMiyabi(v, idx, t, loopNum, lv) {
        var sec = idx >> 4;     // 0:序 1:破 2:急 3:結
        var bar = idx >> 3;     // 0..7
        var beat = idx & 7;     // 0..7
        var climax = loopNum === 1 || lv >= 2;

        var k = T_MIYABI_KOTO[idx];
        var f = T_MIYABI_FUE[idx];
        var b = T_MIYABI_BASS[idx];
        var hc = T_MIYABI_HICHI[idx];

        // 1. 原曲主軸：十三絃箏（左）＋十七絃バス箏（右）
        if (k !== null) {
            v.koto(k, t, 0.48, 0.062, -0.45, 0.28, 2, false);
            // 急・結・2周目・フィーバーは右chに1オクターブ上の煌びやかな箏装飾を重ねる
            if ((sec >= 2 || climax) && (idx & 1) === 0) {
                v.koto(k + 12, t + 0.008, 0.36, climax ? 0.032 : 0.024, 0.45, 0.4, 0, false);
            }
        }
        if (b !== null) v.koto(b, t, 0.78, 0.082, 0.3, 0.22, 2, true);

        // 2. 原曲主旋律：篠笛・尺八（破から登場、2周目/フィーバーは序から華やかに参加）
        if (f !== null && (sec >= 1 || climax)) {
            v.fue(f, t, 0.5, 0.048, sec === 1 ? 0.22 : -0.22, 0.38, 2, sec === 1 && !climax);
        }

        // 3. 新規追加：篳篥の温かな対旋律（急・結・2周目）
        if (hc !== null && (sec >= 2 || loopNum === 1)) {
            v.hichiriki(hc, t, 0.46, 0.024, -0.45, 1);
        }

        // 4. 原曲＋強化：急の三味線アクセント（2周目・フィーバーは結にも継続）
        if (k !== null && (sec === 2 || (sec === 3 && climax)) && (idx & 1) === 0) {
            v.shamisen(k + 12, t, 0.22, 0.036, 0.35, 0.2, 1);
        }

        // 5. 新規追加：各小節コード追従の笙＋和弦楽ストリングス＋薩摩琵琶
        if (beat === 0) {
            var ch = C_MIYABI[bar];
            v.sho(ch, t, 1.35, 0.022, 0, 0);
            if (sec >= 1 || climax) {
                v.strings(ch, t, 1.32, (sec >= 2 || climax) ? 0.034 : 0.022, 0);
            }
            if ((idx & 15) === 0) {
                v.biwa(ch[0] - 12, t, 0.75, 0.042, -0.55, 1);
            }
        }

        // 6. 新規追加：節目の梵鐘・神楽鈴・箏グリッサンド滝流し
        if (idx === 0) {
            v.bonsho(38, t, 0.055, 0);
            v.taiko('suzu', t, 0.026, 0.55, 0);
        } else if (idx === 32 || (idx === 48 && climax)) {
            v.taiko('suzu', t, 0.024, -0.55, 0);
        }
        if (idx === 31 || idx === 63 || (climax && idx === 15)) {
            v.gliss(GLISS_MIYABI, t, 0.022, 0.032, 0);
        }

        // 7. 打楽器（大太鼓・小鼓・大鼓・締太鼓・ロール）
        var big = idx === 0 || idx === 32;
        if (beat === 0) v.taiko(big ? 'odon' : 'don', t, big ? 0.125 : 0.08, 0, 2);
        if (beat === 4) v.taiko('pon', t, 0.058, -0.45, 2);
        if (beat === 6 && (sec >= 1 || climax)) v.taiko('chon', t, 0.042, -0.3, 1);
        if ((sec >= 2 || lv >= 1) && (idx & 3) === 2) v.taiko('ka', t, 0.042, 0.45, 1);
        if (lv >= 2 && beat === 2) v.taiko('kane', t, 0.03, 0.6, 0);
        if (idx === 60 || (climax && idx === 28)) v.roll(t, 0.16, 5, 0.034, 0.25, 1);
    }

    // Track 1: 陣（合戦絵巻）— 原曲T_JIN_*完全継承＋動低音・琵琶・篠笛オクターブ・金管・弦楽・陣太鼓
    function stepJin(v, idx, t, loopNum, lv) {
        var sec = idx >> 4;
        var bar = idx >> 3;
        var beat = idx & 7;
        var climax = loopNum === 1 || lv >= 2;

        var s = T_JIN_SHAMISEN[idx];
        var sk = T_JIN_SHAKU[idx];
        var b = T_JIN_BASS[idx];

        // 1. 原曲主役：津軽三味線（右寄り）＋対極に十三絃箏の鋭い合いの手（左寄り）
        if (s !== null) {
            v.shamisen(s, t, 0.25, 0.072, 0.38, 0.18, 2);
            if ((sec >= 2 || climax) && (idx & 1) === 0) {
                v.koto(s + 12, t, 0.3, 0.038, -0.48, 0.25, 1, false);
            }
        }

        // 2. 原曲主旋律：尺八（破から登場）＋ 急・結・2周目は篠笛オクターブ上重ねで壮絶な迫力！
        if (sk !== null && (sec >= 1 || climax)) {
            v.fue(sk, t, 0.45, 0.054, -0.22, 0.32, 2, true);
            if (sec >= 2 || climax) {
                v.fue(sk + 12, t, 0.42, climax ? 0.036 : 0.028, 0.25, 0.38, 1, false);
            }
        }

        // 3. 強化：動く十七絃バス箏＋薩摩琵琶の五度パワーコード
        if (b !== null) {
            v.koto(b, t, 0.56, 0.088, 0.2, 0.16, 2, true);
        }
        if (beat === 0) {
            var ch = C_JIN[bar];
            v.biwa(ch[0], t, 0.68, 0.055, -0.55, 1);
            if (sec >= 1 || climax) {
                v.strings(ch, t, 1.28, (sec >= 2 || climax) ? 0.036 : 0.024, 0);
            }
            if (sec >= 2 || climax) {
                v.brass([ch[0], ch[1]], t, 0.72, climax ? 0.036 : 0.026, 0.15, 0);
            }
        }

        // 4. 節目：梵鐘（開戦の合図）＆ 箏グリッサンド
        if (idx === 0 || idx === 32) {
            v.bonsho(38, t, 0.048, 0);
        }
        if (idx === 31 || idx === 63) {
            v.gliss(GLISS_JIN, t, 0.02, 0.034, 0);
        }

        // 5. 陣太鼓フルバッテリー（大太鼓・締太鼓・小鼓・縁打ち・摺鉦・乱打ロール）
        var big = idx === 0 || idx === 32;
        if ((idx & 3) === 0) v.taiko(big ? 'odon' : 'don', t, big ? 0.145 : 0.095, 0, 2);
        else if ((idx & 3) === 2) {
            v.taiko('pon', t, 0.062, -0.45, 2);
            if (sec >= 2 || climax) v.taiko('ten', t, 0.055, 0.3, 1);
        } else if ((idx & 1) === 1) {
            v.taiko('ka', t, 0.046, 0.45, 1);
        }
        if ((idx & 3) === 1 && (idx >= 16 || lv >= 1)) v.taiko('kane', t, 0.044, 0.6, 1);
        if (lv >= 2 && (idx & 7) === 0) v.taiko('suzu', t, 0.022, -0.55, 0);
        if (idx === 30 || idx === 62 || (climax && idx === 46)) v.roll(t, 0.16, 6, 0.042, 0, 1);
    }

    // Track 2: 暁（維新疾走）— 原曲T_AK_*完全継承＋和洋折衷シンフォニー・金管・三味線・動低音
    function stepAkatsuki(v, idx, t, loopNum, lv) {
        var sec = idx >> 4;
        var bar = idx >> 3;
        var beat = idx & 7;
        var climax = loopNum === 1 || lv >= 2;

        var k = T_AK_KOTO[idx];
        var m = T_AK_MELODY[idx];
        var b = T_AK_BASS[idx];

        // 1. 原曲主軸：ヨナ抜き音階の箏（左）＋ 急/2周目は津軽三味線の跳ねる裏打ち（右）
        if (k !== null) {
            v.koto(k, t, 0.44, 0.062, -0.45, 0.28, 2, false);
            if ((sec >= 2 || climax) && (idx & 1) === 1) {
                v.shamisen(k, t, 0.2, 0.038, 0.45, 0.18, 1);
            }
        }

        // 2. 原曲主旋律：篠笛（破から登場、2周目/フィーバーは序から＆オクターブ装飾）
        if (m !== null && (sec >= 1 || climax)) {
            v.fue(m, t, 0.46, 0.05, 0.25, 0.3, 2, false);
            if (climax && sec >= 2) {
                v.koto(m + 12, t, 0.34, 0.026, -0.25, 0.35, 0, false);
            }
        }

        // 3. 強化：躍動する十七絃ベースライン
        if (b !== null) {
            v.koto(b, t, 0.62, 0.082, 0.3, 0.2, 2, true);
        }

        // 4. 和洋折衷シンフォニー和声（濁りを解消した明快なヨナ抜き長調コード＋弦楽＋金管）
        if (beat === 0) {
            var ch = C_AK[bar];
            if ((idx & 15) === 0) v.sho(ch, t, 1.45, 0.02, 0, 0);
            if (sec >= 1 || climax) {
                v.strings(ch, t, 1.32, (sec >= 2 || climax) ? 0.036 : 0.024, 0);
            }
            if ((sec >= 2 || climax) && (idx & 15) === 0) {
                v.brass([ch[0] - 12, ch[1] - 12], t, 0.78, climax ? 0.036 : 0.026, -0.2, 0);
            }
        }

        // 5. 節目：神楽鈴＆箏グリッサンド花火
        if (idx === 0 || idx === 32) {
            v.taiko('suzu', t, 0.026, 0.55, 0);
        }
        if (idx === 31 || idx === 63) {
            v.gliss(GLISS_AK, t, 0.02, 0.034, 0);
        }

        // 6. 維新の祝祭ビート（大太鼓・締太鼓・縁打ち・拍子木・摺鉦）
        var big = idx === 0 || idx === 32;
        if ((idx & 3) === 0) v.taiko(big ? 'odon' : 'don', t, big ? 0.12 : 0.082, 0, 2);
        if ((idx & 3) === 2) {
            v.taiko('ka', t, 0.052, 0.45, 2);
            if (sec >= 2 || climax) v.taiko('ten', t, 0.05, -0.3, 1);
        }
        if ((idx & 7) === 6) v.taiko('hyoshi', t, 0.044, -0.5, 1);
        if ((sec >= 2 || lv >= 1) && (idx & 3) === 1) v.taiko('kane', t, 0.034, 0.55, 0);
        if (idx === 60 || (climax && idx === 28)) v.roll(t, 0.14, 4, 0.034, -0.2, 1);
    }

    // Track 3: 桜（幻想夜想曲）— 月夜に響く尺八・十三絃箏・神楽鈴・和弦楽
    function stepSakura(v, idx, t, loopNum, lv) {
        var sec = idx >> 4;
        var bar = idx >> 3;
        var beat = idx & 7;
        var climax = loopNum === 1 || lv >= 2;

        var k = T_SAKURA_KOTO[idx];
        var m = T_SAKURA_LEAD[idx];
        var b = T_SAKURA_BASS[idx];

        if (k !== null) {
            v.koto(k, t, 0.65, 0.055, (idx & 2) ? 0.4 : -0.4, 0.4, 2, false);
            if (climax && (idx & 3) === 2) {
                v.koto(k + 12, t, 0.45, 0.024, (idx & 2) ? -0.45 : 0.45, 0.45, 0, false);
            }
        }
        if (b !== null) v.koto(b, t, 1.05, 0.072, 0, 0.28, 2, true);

        if (m !== null) {
            v.fue(m, t, 0.85, 0.052, -0.2, 0.48, 2, true); // 尺八ソロ
            if (sec >= 2 || climax) {
                v.fue(m + 12, t, 0.72, 0.028, 0.3, 0.5, 1, false); // 高音篠笛エコー
            }
        }

        if (beat === 0) {
            var ch = C_SAKURA[bar];
            v.sho(ch, t, 1.5, 0.02, 0, 0);
            if (sec >= 1 || climax) v.strings(ch, t, 1.45, 0.028, 0);
        }

        if (idx === 0) {
            v.bonsho(38, t, 0.055, 0);
            v.taiko('suzu', t, 0.028, 0.55, 0);
        } else if (idx === 32) {
            v.taiko('suzu', t, 0.025, -0.55, 0);
        }
        if (idx === 31 || idx === 63) {
            v.gliss(GLISS_SAKURA, t, 0.026, 0.028, 0);
        }

        if (beat === 0) v.taiko('don', t, 0.06, 0, 2);
        if (beat === 4) v.taiko('pon', t, 0.048, -0.4, 1);
        if (lv >= 1 && beat === 6) v.taiko('ka', t, 0.032, 0.45, 0);
    }

    var TRACKS = [
        { id: 'miyabi',   name: '雅（平安の大合奏）', level: 1.72, step: stepMiyabi },
        { id: 'jin',      name: '陣（合戦絵巻）',     level: 1.78, step: stepJin },
        { id: 'akatsuki', name: '暁（維新疾走）',     level: 1.70, step: stepAkatsuki },
        { id: 'sakura',   name: '桜（幻想夜想曲）',   level: 1.65, step: stepSakura }
    ];

    /* ---------------------------------------------------------------------
     * プレイヤー（5ch共有パンバス＋共有残響＆付点8分ディレイ＋優先度ボイス制御）
     * ------------------------------------------------------------------- */
    function createPlayer(ctx, dest) {
        var verb = ctx.createConvolver();
        verb.buffer = makeImpulse(ctx);
        var verbOut = ctx.createGain();
        verbOut.gain.value = 0.52;

        // 箏・篠笛に心地よい奥行きを与える付点8分ステレオディレイ
        var delayIn = ctx.createGain();
        delayIn.gain.value = 0.16;
        var delayNode = ctx.createDelay(0.6);
        delayNode.delayTime.value = STEP * 1.5; // 0.2475秒
        var delayLP = ctx.createBiquadFilter();
        delayLP.type = 'lowpass';
        delayLP.frequency.value = 2300;
        var delayFb = ctx.createGain();
        delayFb.gain.value = 0.22;

        delayIn.connect(delayNode);
        delayNode.connect(delayLP);
        delayLP.connect(delayFb);
        delayFb.connect(delayNode);

        var comp = ctx.createDynamicsCompressor();
        comp.threshold.value = -11;
        comp.knee.value = 8;
        comp.ratio.value = 10;
        comp.attack.value = 0.003;
        comp.release.value = 0.16;

        var vol = ctx.createGain();
        vol.gain.value = 0.8;
        var analyser = ctx.createAnalyser();
        analyser.fftSize = 256;
        analyser.smoothingTimeConstant = 0.8;

        verb.connect(verbOut);
        verbOut.connect(comp);
        delayLP.connect(comp);
        comp.connect(vol);
        vol.connect(analyser);

        var p = {
            _ctx: ctx,
            _dest: dest,
            _verb: verb,
            _delayIn: delayIn,
            _comp: comp,
            _vol: vol,
            _an: analyser,
            _noise: makeNoise(ctx),
            _curve: makeCurve(2.8),
            _sessions: new Set(),
            _session: null,
            _index: -1,
            _voices: 0,
            _intensity: 0,
            _outOn: false,
            _volume: 0.8
        };

        function resumeCtx() {
            try {
                if (ctx.state !== 'running' && typeof ctx.resume === 'function') {
                    var r = ctx.resume();
                    if (r && typeof r.catch === 'function') r.catch(function () {});
                }
            } catch (e) { /* ignore */ }
        }

        function setReverbReturn(target, time, ramp) {
            try {
                var cur = verbOut.gain.value;
                verbOut.gain.cancelScheduledValues(time);
                verbOut.gain.setValueAtTime(cur, time);
                verbOut.gain.linearRampToValueAtTime(target, time + ramp);
            } catch (e) { /* ignore */ }
        }

        // セッション専用の5方向共有パンバスを構築（L, ML, C, MR, R）
        function createPanBuses(sessionBus) {
            var pans = [-0.58, -0.28, 0, 0.28, 0.58];
            return pans.map(function (panVal) {
                var dry = ctx.createGain();
                var wetLo = ctx.createGain(); wetLo.gain.value = 0.22;
                var wetHi = ctx.createGain(); wetHi.gain.value = 0.48;
                var dly = ctx.createGain();   dly.gain.value = 0.35;
                var panner = null;

                if (ctx.createStereoPanner) {
                    panner = ctx.createStereoPanner();
                    panner.pan.value = panVal;
                    dry.connect(panner);
                    panner.connect(sessionBus);
                } else {
                    dry.connect(sessionBus);
                }
                wetLo.connect(verb);
                wetHi.connect(verb);
                dly.connect(delayIn);

                return { dry: dry, wetLo: wetLo, wetHi: wetHi, dly: dly, panner: panner };
            });
        }

        function startSession(i) {
            var now = ctx.currentTime;
            setReverbReturn(0.52, now, 0.05);
            var bus = ctx.createGain();
            var S = {
                idx: i,
                track: TRACKS[i],
                bus: bus,
                panBuses: createPanBuses(bus),
                voices: new Set(),
                timer: null,
                step: 0,
                next: now + 0.06,
                stopping: false,
                torn: false,
                anchor: null,
                api: null
            };
            bus.gain.setValueAtTime(0.0001, now);
            bus.gain.exponentialRampToValueAtTime(S.track.level, now + FADE_IN);
            bus.connect(comp);
            S.api = makeApi(p, S);
            p._sessions.add(S);
            p._session = S;
            if (!p._outOn) {
                vol.connect(dest);
                p._outOn = true;
            }
            S.timer = setInterval(function () { tick(S); }, TICK_MS);
            tick(S);
        }

        function tick(S) {
            if (S.stopping) return;
            try {
                var now = ctx.currentTime;
                if (S.next < now) S.next = now + 0.02;
                var lim = now + AHEAD;
                while (S.next < lim) {
                    var idx = S.step % STEPS;
                    var loopNum = Math.floor(S.step / STEPS) & 1; // 0: 1周目 / 1: 2周目クライマックス
                    S.track.step(S.api, idx, S.next, loopNum, p._intensity);
                    S.step++;
                    S.next += STEP;
                }
            } catch (e) { /* never throw into the page */ }
        }

        function endSession(S, fade) {
            if (S.stopping) return;
            S.stopping = true;
            if (S.timer !== null) {
                clearInterval(S.timer);
                S.timer = null;
            }
            try {
                var now = ctx.currentTime;
                var tEnd = now + fade;
                var cur = S.bus.gain.value;
                S.bus.gain.cancelScheduledValues(now);
                S.bus.gain.setValueAtTime(cur, now);
                S.bus.gain.linearRampToValueAtTime(0, tEnd);
                S.voices.forEach(function (rec) {
                    var t = Math.min(rec.t1, tEnd);
                    for (var i = 0; i < rec.srcs.length; i++) {
                        try { rec.srcs[i].stop(t); } catch (e) { /* ignore */ }
                    }
                });
                var anchor = ctx.createOscillator();
                anchor.onended = function () { teardown(S); };
                anchor.start(now);
                anchor.stop(tEnd + 0.03);
                S.anchor = anchor;
            } catch (e) {
                teardown(S);
            }
        }

        function teardown(S) {
            if (S.torn) return;
            S.torn = true;
            if (S.timer !== null) {
                clearInterval(S.timer);
                S.timer = null;
            }
            Array.from(S.voices).forEach(function (rec) { releaseRec(p, S, rec); });
            S.voices.clear();
            S.panBuses.forEach(function (pb) {
                disconnectQuiet(pb.dry);
                disconnectQuiet(pb.wetLo);
                disconnectQuiet(pb.wetHi);
                disconnectQuiet(pb.dly);
                if (pb.panner) disconnectQuiet(pb.panner);
            });
            disconnectQuiet(S.bus);
            p._sessions.delete(S);
            if (p._session === S) p._session = null;
            if (p._sessions.size === 0 && p._outOn) {
                try { vol.disconnect(dest); } catch (e) { /* ignore */ }
                p._outOn = false;
            }
        }

        function fadeOutAll(fade) {
            Array.from(p._sessions).forEach(function (S) { endSession(S, fade); });
        }

        return {
            play: function (i) {
                var n = Number(i);
                if (!(n === Math.floor(n) && n >= 0 && n < TRACKS.length)) return;
                if (p._session && !p._session.stopping && p._session.idx === n) return;
                try {
                    resumeCtx();
                    fadeOutAll(FADE_SWITCH);
                    p._index = n;
                    startSession(n);
                } catch (e) {
                    p._index = -1;
                }
            },
            stop: function () {
                p._index = -1;
                try { setReverbReturn(0, ctx.currentTime, FADE_STOP); } catch (e) { /* ignore */ }
                Array.from(p._sessions).forEach(function (S) { endSession(S, FADE_STOP); });
            },
            setVolume: function (v) {
                var x = Number(v);
                if (!isFinite(x)) return;
                p._volume = clamp(x, 0, 1);
                try { vol.gain.setTargetAtTime(p._volume, ctx.currentTime, 0.03); } catch (e) { /* ignore */ }
            },
            setIntensity: function (lv) {
                p._intensity = clamp(Number(lv) || 0, 0, 2);
            },
            get index() { return p._index; },
            get analyser() { return analyser; }
        };
    }

    global.KOSA_BGM.rekida = {
        title: '歴打',
        tracks: TRACKS.map(function (t) { return { id: t.id, name: t.name }; }),
        create: function (ctx, dest) { return createPlayer(ctx, dest); }
    };
})(typeof window !== 'undefined' ? window : this);
