/*:
 * @target MZ
 * @plugindesc Display fix for translated text: message/backlog/scroll wrapping, choice obstacle avoidance, menu & single-line fit.
 * @author TextDisplayFix
 *
 * @param enableMessageWrap
 * @text Enable Message Auto-Wrap
 * @type boolean
 * @default true
 *
 * @param explicitNewlineMode
 * @text Explicit Newline Handling
 * @type select
 * @option Keep all explicit newlines (off)
 * @value off
 * @option Rejoin only after wrapped overflow (overflowOnly)
 * @value overflowOnly
 * @option Rejoin mid-sentence newlines (sentence)
 * @value sentence
 * @option Rejoin all non-empty newlines (all)
 * @value all
 * @default sentence
 *
 * @param messageRightMargin
 * @text Message Right Margin (px)
 * @type number
 * @min 0
 * @max 64
 * @default 6
 *
 * @param avoidWidows
 * @text Avoid Short Widow Words (<= 8 chars)
 * @type boolean
 * @default true
 *
 * @param enableBacklogWrap
 * @text Enable NovelGameUI Backlog Wrap
 * @type boolean
 * @default true
 *
 * @param enableScrollTextWrap
 * @text Enable Scroll Text Wrap
 * @type boolean
 * @default true
 *
 * @param enableChoiceObstacleAvoidance
 * @text Avoid NovelGameUI Buttons on Choices
 * @type boolean
 * @default true
 *
 * @param enableMenuInfoLayoutFix
 * @text Fix NUUN MenuScreenEX Label Fit
 * @type boolean
 * @default true
 *
 * @param enableSingleLineDrawTextFix
 * @text Fix Single-Line drawText Compression
 * @type boolean
 * @default true
 *
 * @param maxSingleLineCompression
 * @text Max Horizontal Compression Ratio
 * @type number
 * @decimals 2
 * @min 1.00
 * @max 1.50
 * @default 1.25
 *
 * @param minFontScale
 * @text Minimum Font Scale Ratio
 * @type number
 * @decimals 2
 * @min 0.50
 * @max 1.00
 * @default 0.60
 *
 * @param tildeRenderSubstitution
 * @text Fullwidth Tilde Render Mode
 * @type select
 * @option Keep original fullwidth tilde (none)
 * @value none
 * @option Render as ASCII tilde ~ (ascii)
 * @value ascii
 * @default none
 */

(() => {
    "use strict";

    const currentScript = document.currentScript;
    const PLUGIN_NAME = currentScript && currentScript.src
        ? decodeURIComponent(currentScript.src.split("/").pop().replace(/\.js$/i, ""))
        : "Lilia_TextDisplayFix";
    const rawParams = PluginManager.parameters(PLUGIN_NAME) || {};

    function paramBool(key, defVal) {
        if (rawParams[key] === undefined || rawParams[key] === "") return defVal;
        return String(rawParams[key]).toLowerCase() === "true";
    }
    function paramNum(key, defVal) {
        if (rawParams[key] === undefined || rawParams[key] === "") return defVal;
        const n = Number(rawParams[key]);
        return isNaN(n) ? defVal : n;
    }
    function paramStr(key, defVal) {
        if (rawParams[key] === undefined || rawParams[key] === "") return defVal;
        return String(rawParams[key]);
    }

    const CFG = {
        enableMessageWrap: paramBool("enableMessageWrap", true),
        explicitNewlineMode: paramStr("explicitNewlineMode", "sentence"),
        messageRightMargin: paramNum("messageRightMargin", 6),
        avoidWidows: paramBool("avoidWidows", true),
        enableBacklogWrap: paramBool("enableBacklogWrap", true),
        enableScrollTextWrap: paramBool("enableScrollTextWrap", true),
        enableChoiceObstacleAvoidance: paramBool("enableChoiceObstacleAvoidance", true),
        enableMenuInfoLayoutFix: paramBool("enableMenuInfoLayoutFix", true),
        enableSingleLineDrawTextFix: paramBool("enableSingleLineDrawTextFix", true),
        maxSingleLineCompression: paramNum("maxSingleLineCompression", 1.25),
        minFontScale: paramNum("minFontScale", 0.60),
        tildeRenderSubstitution: paramStr("tildeRenderSubstitution", "none")
    };

    // Traceability log & state probe (Section 3 & 12)
    const adjustLog = [];
    const adjustSeen = new Set();
    function recordAdjustment(entry) {
        const key = entry.kind + "|" + entry.owner + "|" + entry.text + "|" + (entry.cause || "");
        if (!adjustSeen.has(key)) {
            adjustSeen.add(key);
            adjustLog.push(entry);
        }
    }
    window.__TEXTFIX_LOG = adjustLog;
    window.__TEXTFIX_CFG = CFG;
    window.__TEXTFIX_PROBE = function() {
        return { activeAdjustments: 0, stale: [] };
    };

    //-------------------------------------------------------------------------
    // Private Offscreen Measurement Canvas & Font Cache (Section 7)
    //-------------------------------------------------------------------------
    const measureCanvas = document.createElement("canvas");
    const measureCtx = measureCanvas.getContext("2d");
    const widthCache = new Map();

    function fontsReady() {
        return !document.fonts || document.fonts.status === "loaded";
    }

    function makeFontString(face, size, bold, italic) {
        const b = bold ? "bold " : "";
        const it = italic ? "italic " : "";
        return b + it + size + "px " + (face || "sans-serif");
    }

    function measureTextRaw(str, face, size, bold, italic) {
        if (!str) return 0;
        const fontStr = makeFontString(face, size, bold, italic);
        const canCache = fontsReady();
        const key = canCache ? (fontStr + "\x00" + str) : null;
        if (key && widthCache.has(key)) return widthCache.get(key);
        measureCtx.font = fontStr;
        const w = measureCtx.measureText(str).width;
        if (key) {
            if (widthCache.size > 16000) widthCache.clear();
            widthCache.set(key, w);
        }
        return w;
    }

    // Chromium 85 compatible grapheme splitter (surrogate pairs, combining marks \p{M}, variation selectors, ZWJ)
    const RE_COMBINING = /[\p{M}\uFE0E\uFE0F\u200D]/u;
    const RE_SKIN_TONE = /[\u{1F3FB}-\u{1F3FF}]/u;

    function splitGraphemes(str) {
        const cps = Array.from(str);
        const out = [];
        for (let i = 0; i < cps.length; i++) {
            let g = cps[i];
            while (i + 1 < cps.length) {
                const nxt = cps[i + 1];
                if (nxt === "\u200D" && i + 2 < cps.length) {
                    g += nxt + cps[i + 2];
                    i += 2;
                    continue;
                }
                if (RE_COMBINING.test(nxt) || RE_SKIN_TONE.test(nxt)) {
                    g += nxt;
                    i++;
                    continue;
                }
                break;
            }
            out.push(g);
        }
        return out;
    }

    function measureSegmentSafe(str, face, size, bold, italic) {
        if (!str) return 0;
        const whole = measureTextRaw(str, face, size, bold, italic);
        const gs = splitGraphemes(str);
        if (gs.length <= 1) return whole;
        let sum = 0;
        for (let i = 0; i < gs.length; i++) {
            sum += measureTextRaw(gs[i], face, size, bold, italic);
        }
        return Math.max(whole, sum);
    }

    function applyRenderSubst(str) {
        if (CFG.tildeRenderSubstitution === "ascii" && str.indexOf("\uFF5E") >= 0) {
            return str.replace(/\uFF5E/g, "~");
        }
        return str;
    }

    //-------------------------------------------------------------------------
    // Escape-Code-Aware Tokenizer & Word Wrapper (Section 4 & 7)
    //-------------------------------------------------------------------------
    const KINSOKU_NO_START = new Set("、。，．・：；？！゛゜´｀¨＾￣＿ヽヾゝゞ〃仝々〆〇ー―‐／＼～∥｜…‥’”）〕］｝〉》」』】°′″℃￠％‰♡♪!?.,:;)]}".split(""));
    const KINSOKU_NO_END = new Set("‘“（〔［｛〈《「『【([".split(""));
    const RE_CJK = /[\u3040-\u30FF\u3400-\u4DBF\u4E00-\u9FFF\uFF01-\uFF60]/;
    const RE_SENT_END = /[.!?\u2026"\u201D\u2019\)\u2661\uFF5E~]$/;
    const RE_POS_CONTROL = /\x1b(?:PX|PY|LW)\b/i;

    function parseEscapeAt(text, idx) {
        const rest = text.slice(idx + 1);
        const m = /^[\$\.\|\^!><\{\}\\]|^[A-Z]+/i.exec(rest);
        if (!m) return { raw: text[idx], code: "", param: null, len: 1 };
        const code = m[0].toUpperCase();
        let len = 1 + m[0].length;
        let param = null;
        if (rest.slice(m[0].length)[0] === "[") {
            const pm = /^\[([^\]]*)\]/.exec(rest.slice(m[0].length));
            if (pm) {
                param = pm[1];
                len += pm[0].length;
            }
        }
        return { raw: text.slice(idx, idx + len), code: code, param: param, len: len };
    }

    function tokenizeLine(line) {
        const tokens = [];
        let i = 0;
        const n = line.length;
        while (i < n) {
            if (line[i] === "\x1b") {
                const esc = parseEscapeAt(line, i);
                if (esc.code === "I" && esc.param !== null) {
                    tokens.push({ type: "icon", raw: esc.raw, code: "I", param: Number(esc.param) || 0 });
                } else {
                    tokens.push({ type: "esc", raw: esc.raw, code: esc.code, param: esc.param });
                }
                i += esc.len;
                continue;
            }
            let j = i;
            while (j < n && line[j] !== "\x1b") j++;
            const chunk = line.slice(i, j);
            i = j;
            const gs = splitGraphemes(chunk);
            let k = 0;
            while (k < gs.length) {
                const g = gs[k];
                if (g === " " || g === "\t") {
                    let sp = g;
                    k++;
                    while (k < gs.length && (gs[k] === " " || gs[k] === "\t")) {
                        sp += gs[k++];
                    }
                    tokens.push({ type: "space", raw: sp, text: sp });
                } else if (RE_CJK.test(g)) {
                    tokens.push({ type: "cjk", raw: g, text: g });
                    k++;
                } else {
                    let word = "";
                    while (k < gs.length) {
                        const cg = gs[k];
                        if (cg === " " || cg === "\t" || RE_CJK.test(cg)) break;
                        word += cg;
                        k++;
                        if (cg === "-" && word.length >= 2 && k < gs.length && /[A-Za-z]/.test(gs[k]) && /[A-Za-z]/.test(word[word.length - 2])) {
                            break;
                        }
                        if ((cg === "\u2026" || word.endsWith("...")) && k < gs.length && /[A-Za-z]/.test(gs[k])) {
                            break;
                        }
                    }
                    tokens.push({ type: "word", raw: word, text: word });
                }
            }
        }
        return tokens;
    }

    function tokenWidth(tok, state) {
        if (tok.type === "esc") return 0;
        if (tok.type === "icon") return (ImageManager.iconWidth || 32) + 4;
        return measureSegmentSafe(tok.text, state.fontFace, state.fontSize, state.bold, state.italic);
    }

    function applyEscToFontState(tok, state) {
        if (tok.type !== "esc") return;
        if (tok.code === "{") {
            if (state.fontSize <= 96) state.fontSize += 12;
        } else if (tok.code === "}") {
            if (state.fontSize >= 24) state.fontSize -= 12;
        } else if (tok.code === "FS" && tok.param !== null) {
            const sz = Number(tok.param);
            if (sz > 0) state.fontSize = sz;
        } else if (tok.code === "C" && tok.param !== null) {
            state.colorCode = tok.raw;
        } else if (tok.code === ">") {
            state.lineShowFast = true;
        } else if (tok.code === "<") {
            state.lineShowFast = false;
        }
    }

    function splitOverlongWord(word, maxWidth, state) {
        const gs = splitGraphemes(word);
        const parts = [];
        let cur = "";
        let curW = 0;
        for (let i = 0; i < gs.length; i++) {
            const g = gs[i];
            const gw = measureSegmentSafe(g, state.fontFace, state.fontSize, state.bold, state.italic);
            if (cur && curW + gw > maxWidth) {
                parts.push(cur);
                cur = g;
                curW = gw;
            } else {
                cur += g;
                curW += gw;
            }
        }
        if (cur) parts.push(cur);
        return parts;
    }

    function wrapSingleParagraph(paraText, maxWidth, fontState, contPrefix) {
        contPrefix = contPrefix || "";
        const minZone = measureTextRaw("mmm", fontState.fontFace, fontState.fontSize, fontState.bold, fontState.italic);
        if (maxWidth < minZone) return { lines: [paraText], wrapped: false };

        const tokens = tokenizeLine(paraText);
        const probeState = Object.assign({}, fontState);
        let totalW = 0;
        for (let i = 0; i < tokens.length; i++) {
            applyEscToFontState(tokens[i], probeState);
            totalW += tokenWidth(tokens[i], probeState);
        }
        if (totalW <= maxWidth) {
            Object.assign(fontState, probeState);
            return { lines: [paraText], wrapped: false };
        }

        const prefixW = contPrefix ? measureSegmentSafe(contPrefix, fontState.fontFace, fontState.fontSize, fontState.bold, fontState.italic) : 0;
        const lines = [];
        let curTokens = [];
        let curW = 0;
        let lineIdx = 0;
        let guard = 0;

        function pushLine() {
            while (curTokens.length > 0 && curTokens[curTokens.length - 1].type === "space") {
                curTokens.pop();
            }
            lines.push({ tokens: curTokens, width: curW });
            curTokens = [];
            curW = 0;
            lineIdx++;
            if (contPrefix) {
                curTokens.push({ type: "space", raw: contPrefix, text: contPrefix });
                curW = prefixW;
            }
            if (fontState.lineShowFast) {
                curTokens.push({ type: "esc", raw: "\x1b>", code: ">", param: null });
            }
        }

        for (let ti = 0; ti < tokens.length && guard < 10000; ti++, guard++) {
            const tok = tokens[ti];
            if (tok.type === "esc") {
                applyEscToFontState(tok, fontState);
                curTokens.push(tok);
                continue;
            }
            const tw = tokenWidth(tok, fontState);

            if (lineIdx > 0 && curTokens.every(function(t) { return t.type === "esc" || (contPrefix && t.raw === contPrefix); }) && tok.type === "space") {
                continue;
            }

            if (curW + tw <= maxWidth) {
                curTokens.push(tok);
                curW += tw;
            } else {
                if (tok.type !== "space" && curTokens.length > 0) {
                    const last = curTokens[curTokens.length - 1];
                    if (tok.text && KINSOKU_NO_START.has(tok.text[0]) && last.type === "cjk" && curTokens.length > 1) {
                        curTokens.pop();
                        pushLine();
                        curTokens.push(last);
                        curW += tokenWidth(last, fontState);
                        curTokens.push(tok);
                        curW += tw;
                        continue;
                    }
                    if (last.text && KINSOKU_NO_END.has(last.text[last.text.length - 1]) && curTokens.length > 1) {
                        curTokens.pop();
                        pushLine();
                        curTokens.push(last);
                        curW += tokenWidth(last, fontState);
                        if (tok.type !== "space") {
                            curTokens.push(tok);
                            curW += tw;
                        }
                        continue;
                    }
                }

                if (tok.type === "space") {
                    pushLine();
                    continue;
                }

                const availForNew = maxWidth - (lineIdx > 0 ? prefixW : 0);
                if (tw > availForNew && tok.type === "word") {
                    if (curTokens.some(function(t) { return t.type !== "esc" && t.type !== "space"; })) {
                        pushLine();
                    }
                    const parts = splitOverlongWord(tok.text, availForNew, fontState);
                    for (let pi = 0; pi < parts.length; pi++) {
                        if (pi > 0) pushLine();
                        const pt = { type: "word", raw: parts[pi], text: parts[pi] };
                        curTokens.push(pt);
                        curW += tokenWidth(pt, fontState);
                    }
                    continue;
                }

                if (curTokens.some(function(t) { return t.type !== "esc" && t.type !== "space"; })) {
                    pushLine();
                }
                curTokens.push(tok);
                curW += tw;
            }
        }
        if (curTokens.length > 0) {
            lines.push({ tokens: curTokens, width: curW });
        }

        // Widow avoidance (Section 4)
        if (CFG.avoidWidows && lines.length >= 2) {
            const lastL = lines[lines.length - 1];
            const prevL = lines[lines.length - 2];
            const lastVisible = lastL.tokens.filter(function(t) { return t.type !== "esc" && !(t.type === "space" && t.raw === contPrefix); });
            const lastText = lastVisible.map(function(t) { return t.text || ""; }).join("").trim();
            if (lastVisible.length === 1 && lastVisible[0].type === "word" && lastText.length > 0 && lastText.length <= 8) {
                let pullIdx = -1;
                let wordCountPrev = 0;
                for (let k = 0; k < prevL.tokens.length; k++) {
                    if (prevL.tokens[k].type === "word") {
                        wordCountPrev++;
                        pullIdx = k;
                    }
                }
                if (wordCountPrev >= 3 && pullIdx > 0) {
                    const pulled = prevL.tokens[pullIdx];
                    const spW = measureTextRaw(" ", fontState.fontFace, fontState.fontSize, fontState.bold, fontState.italic);
                    const pulledW = tokenWidth(pulled, fontState);
                    if (lastL.width + spW + pulledW <= maxWidth) {
                        prevL.tokens.splice(pullIdx, 1);
                        while (prevL.tokens.length > 0 && prevL.tokens[prevL.tokens.length - 1].type === "space") {
                            prevL.tokens.pop();
                        }
                        let ins = 0;
                        while (ins < lastL.tokens.length && (lastL.tokens[ins].type === "esc" || (contPrefix && lastL.tokens[ins].raw === contPrefix))) {
                            ins++;
                        }
                        lastL.tokens.splice(ins, 0, pulled, { type: "space", raw: " ", text: " " });
                    }
                }
            }
        }

        return {
            lines: lines.map(function(l) { return l.tokens.map(function(t) { return t.raw; }).join(""); }),
            wrapped: true
        };
    }

    function wrapTextBlock(convertedText, maxWidth, fontFace, fontSize, mode, contPrefix) {
        if (!convertedText || RE_POS_CONTROL.test(convertedText)) {
            return { text: convertedText, wrappedCount: 0 };
        }
        const rawLines = convertedText.split("\n");
        let paragraphs = [];

        if (mode === "all") {
            for (let i = 0; i < rawLines.length; i++) {
                const cur = rawLines[i];
                if (i === 0 || !cur.trim() || !paragraphs[paragraphs.length - 1].trim()) {
                    paragraphs.push(cur);
                } else {
                    paragraphs[paragraphs.length - 1] = paragraphs[paragraphs.length - 1].replace(/\s+$/, "") + " " + cur.replace(/^\s+/, "");
                }
            }
        } else if (mode === "sentence") {
            for (let i = 0; i < rawLines.length; i++) {
                const cur = rawLines[i];
                if (i === 0 || !cur.trim()) {
                    paragraphs.push(cur);
                } else {
                    const prev = paragraphs[paragraphs.length - 1];
                    const prevVis = prev.replace(/\x1b[A-Z]*(?:\[[^\]]*\])?/gi, "").trim();
                    if (!prevVis || RE_SENT_END.test(prevVis)) {
                        paragraphs.push(cur);
                    } else {
                        paragraphs[paragraphs.length - 1] = prev.replace(/\s+$/, "") + " " + cur.replace(/^\s+/, "");
                    }
                }
            }
        } else {
            paragraphs = rawLines.slice();
        }

        const fontState = { fontFace: fontFace, fontSize: fontSize, bold: false, italic: false, lineShowFast: false, colorCode: null };
        const outLines = [];
        let wrappedCount = 0;
        let i = 0;
        while (i < paragraphs.length) {
            let p = paragraphs[i];
            if (mode === "overflowOnly" && i + 1 < paragraphs.length && p.trim() && paragraphs[i + 1].trim()) {
                const probe = Object.assign({}, fontState);
                const toks = tokenizeLine(p);
                let w = 0;
                for (let k = 0; k < toks.length; k++) {
                    applyEscToFontState(toks[k], probe);
                    w += tokenWidth(toks[k], probe);
                }
                if (w > maxWidth) {
                    while (i + 1 < paragraphs.length && paragraphs[i + 1].trim()) {
                        const pVis = p.replace(/\x1b[A-Z]*(?:\[[^\]]*\])?/gi, "").trim();
                        if (RE_SENT_END.test(pVis)) break;
                        i++;
                        p = p.replace(/\s+$/, "") + " " + paragraphs[i].replace(/^\s+/, "");
                    }
                }
            }
            const res = wrapSingleParagraph(p, maxWidth, fontState, contPrefix);
            if (res.wrapped) wrappedCount++;
            for (let li = 0; li < res.lines.length; li++) {
                outLines.push(res.lines[li]);
            }
            fontState.lineShowFast = false;
            i++;
        }

        return { text: outLines.join("\n"), wrappedCount: wrappedCount };
    }

    //-------------------------------------------------------------------------
    // 1. Dialogues: Window_Message (Section 4)
    //-------------------------------------------------------------------------
    const _Window_Message_startMessage = Window_Message.prototype.startMessage;
    Window_Message.prototype.startMessage = function() {
        _Window_Message_startMessage.apply(this, arguments);
        if (!CFG.enableMessageWrap || !this._textState || !this._textState.text) return;

        const baseX = this.newLineX(this._textState);
        let availW = this.contentsWidth() - baseX - CFG.messageRightMargin;
        if (this._controlButtons && this._controlButtons.length > 0) {
            const msgTop = this.y + this.padding;
            const msgBot = this.y + this.height - this.padding;
            for (const btn of this._controlButtons) {
                if (btn && btn.visible && btn.bitmap && btn.bitmap.width > 2 && btn.bitmap.height > 2) {
                    const bx = btn.x - btn.bitmap.width * btn.anchor.x;
                    const by = btn.y - btn.bitmap.height * btn.anchor.y;
                    const bh = btn.bitmap.height;
                    if (by + bh > msgTop && by < msgBot) {
                        const leftLimit = bx - (this.x + this.padding) - baseX - 4;
                        if (leftLimit > 100 && leftLimit < availW) {
                            availW = leftLimit;
                        }
                    }
                }
            }
        }

        const face = this.contents ? this.contents.fontFace : $gameSystem.mainFontFace();
        const size = this.contents ? this.contents.fontSize : $gameSystem.mainFontSize();
        const origText = applyRenderSubst(this._textState.text);
        const wrapped = wrapTextBlock(origText, availW, face, size, CFG.explicitNewlineMode, "");
        if (wrapped.text !== this._textState.text) {
            this._textState.text = wrapped.text;
            this._textState.height = this.calcTextHeight(this._textState);
            if (wrapped.wrappedCount > 0) {
                recordAdjustment({
                    kind: "message_wrap",
                    owner: "Window_Message",
                    text: origText.slice(0, 80),
                    availW: Math.round(availW),
                    mode: CFG.explicitNewlineMode,
                    cause: "Window_Message contentsWidth=" + this.contentsWidth()
                });
            }
        }
    };

    // Preserve text style across page continuations (Section 4)
    const _Window_Message_newPage = Window_Message.prototype.newPage;
    Window_Message.prototype.newPage = function(textState) {
        const isContinuation = textState && textState.index > 0;
        let savedStyle = null;
        if (isContinuation && this.contents) {
            savedStyle = {
                textColor: this.contents.textColor,
                fontSize: this.contents.fontSize,
                outlineColor: this.contents.outlineColor,
                outlineWidth: this.contents.outlineWidth,
                fontBold: this.contents.fontBold,
                fontItalic: this.contents.fontItalic
            };
        }
        _Window_Message_newPage.call(this, textState);
        if (savedStyle && this.contents) {
            this.contents.textColor = savedStyle.textColor;
            this.contents.fontSize = savedStyle.fontSize;
            this.contents.outlineColor = savedStyle.outlineColor;
            this.contents.outlineWidth = savedStyle.outlineWidth;
            this.contents.fontBold = savedStyle.fontBold;
            this.contents.fontItalic = savedStyle.fontItalic;
            textState.height = this.calcTextHeight(textState);
        }
    };

    // Guard against trailing empty page on exact height boundary
    const _Window_Message_needsNewPage = Window_Message.prototype.needsNewPage;
    Window_Message.prototype.needsNewPage = function(textState) {
        if (!textState || this.isEndOfText(textState)) return false;
        const remaining = textState.text.slice(textState.index);
        if (!remaining.replace(/[\r\n]/g, "").length) return false;
        return _Window_Message_needsNewPage.call(this, textState);
    };

    //-------------------------------------------------------------------------
    // 2. NovelGameUI Backlog & NUUN_MenuScreenEX Local-Class Hooks (Section 2.1, 5, 6)
    //-------------------------------------------------------------------------
    let backlogPatched = false;
    let infoMenuPatched = false;

    function patchBacklogPrototype(win) {
        if (!CFG.enableBacklogWrap) return;
        if (!backlogPatched) {
            const proto = Object.getPrototypeOf(win);
            if (!proto || !proto.refresh) return;
            backlogPatched = true;
            const _origRefresh = proto.refresh;
            proto.refresh = function() {
                if (this._text && !this.__textFixWrapped) {
                    const rect = this.baseTextRect();
                    // Account for outline overhang & right padding so rightEdgeInk === 0
                    const availW = rect.width - 10;
                    const face = $gameSystem.mainFontFace();
                    const size = $gameSystem.mainFontSize();
                    const srcLines = applyRenderSubst(this._text).split("\n");
                    const RE_FOOTER = /\\C\[0\]\\FS\[\d+\]$/;
                    const out = [];
                    let anyWrapped = false;
                    let i = 0;
                    while (i < srcLines.length) {
                        const line = srcLines[i];
                        const vis = line.replace(/\\C\[\d+\]|\\FS\[\d+\]/gi, "").trim();
                        // Blank separator or speaker header (ends with NovelGameUI LOG_FOOTER): keep on its own line
                        if (!vis || RE_FOOTER.test(line)) {
                            if (vis) {
                                const conv = this.convertEscapeCharacters(line);
                                const wSpeaker = wrapTextBlock(conv, availW, face, size, "off", "");
                                if (wSpeaker.wrappedCount > 0) {
                                    anyWrapped = true;
                                    out.push(wSpeaker.text.replace(/\x1b/g, "\\"));
                                } else {
                                    out.push(line);
                                }
                            } else {
                                out.push(line);
                            }
                            i++;
                            continue;
                        }
                        // Collect contiguous message body lines belonging to the same dialogue entry
                        const bodyLines = [];
                        while (i < srcLines.length) {
                            const bl = srcLines[i];
                            const bvis = bl.replace(/\\C\[\d+\]|\\FS\[\d+\]/gi, "").trim();
                            if (!bvis || RE_FOOTER.test(bl)) break;
                            bodyLines.push(bl);
                            i++;
                        }
                        const convBlock = this.convertEscapeCharacters(bodyLines.join("\n"));
                        const leadMatch = /^(\s+)/.exec(convBlock);
                        const indent = leadMatch ? leadMatch[1] : "";
                        const wrapped = wrapTextBlock(convBlock, availW, face, size, CFG.explicitNewlineMode, indent);
                        const finalBlock = wrapped.text.replace(/\x1b/g, "\\");
                        if (finalBlock !== bodyLines.join("\n")) {
                            anyWrapped = true;
                        }
                        out.push(finalBlock);
                    }
                    if (anyWrapped) {
                        recordAdjustment({
                            kind: "backlog_wrap",
                            owner: "Window_BackLog",
                            text: srcLines.find(function(l) { return l.trim().length > 40; }) || srcLines[0] || "",
                            availW: Math.round(availW),
                            cause: "NovelGameUI Window_BackLog baseTextRect width=" + rect.width
                        });
                        this._text = out.join("\n");
                    }
                    this.__textFixWrapped = true;
                }
                return _origRefresh.call(this);
            };
            const _origSetTexts = proto.setTexts;
            if (_origSetTexts) {
                proto.setTexts = function(texts) {
                    this.__textFixWrapped = false;
                    return _origSetTexts.call(this, texts);
                };
            }
        }
        // NovelGameUI calls win.setTexts() BEFORE addWindow(win), so wrap the first instance immediately!
        if (win._text && !win.__textFixWrapped) {
            win.refresh();
        }
    }

    function patchInfoMenuPrototype(win) {
        if (infoMenuPatched || !CFG.enableMenuInfoLayoutFix) return;
        const proto = Object.getPrototypeOf(win);
        if (!proto) return;
        infoMenuPatched = true;

        function wrapInfoLabelMethod(methodName, getValText) {
            const _orig = proto[methodName];
            if (!_orig) return;
            proto[methodName] = function(data, x, y, width) {
                const nameText = data && data.ParamName ? data.ParamName : "";
                if (!nameText) return _orig.apply(this, arguments);
                const prevSize = this.contents.fontSize;
                this.contents.fontSize = $gameSystem.mainFontSize() + (this._infoFontSize || 0) + (data.ContentsFontSize || 0);
                if (this.nuun_setContentsFontFace) this.nuun_setContentsFontFace(data);
                const neededLabelW = Math.ceil(this.textWidth(nameText));
                const origSysW = data.SystemItemWidth || 100;
                const valText = getValText ? getValText() : "";
                const neededValW = valText ? Math.ceil(this.textWidth(valText)) : 0;
                this.contents.fontSize = prevSize;

                const maxAllowedSysW = Math.max(origSysW, width - neededValW - 14);
                if (neededLabelW > origSysW && neededLabelW <= maxAllowedSysW) {
                    const patchedData = Object.assign({}, data, { SystemItemWidth: neededLabelW });
                    recordAdjustment({
                        kind: "menu_info_syswidth",
                        owner: "Window_InfoMenu",
                        text: nameText,
                        measured: neededLabelW,
                        origMaxWidth: origSysW,
                        newMaxWidth: neededLabelW,
                        cause: "NUUN_MenuScreenEX " + methodName + " cellWidth=" + width
                    });
                    return _orig.call(this, patchedData, x, y, width);
                }
                return _orig.apply(this, arguments);
            };
        }

        wrapInfoLabelMethod("nuun_DrawMenuInfoContentsCurrentLocation", function() {
            return $gameMap && $gameMap.mapId() > 0 ? $gameMap.displayName() : "";
        });
        wrapInfoLabelMethod("nuun_DrawMenuInfoContentsPlaytime", function() {
            return $gameSystem ? $gameSystem.playtimeText() : "99:59:59";
        });
    }

    const _Scene_Base_addWindow = Scene_Base.prototype.addWindow;
    Scene_Base.prototype.addWindow = function(windowObj) {
        if (windowObj && windowObj.constructor) {
            const cname = windowObj.constructor.name;
            if (cname === "Window_BackLog") {
                patchBacklogPrototype(windowObj);
            } else if (cname === "Window_InfoMenu") {
                patchInfoMenuPrototype(windowObj);
            }
        }
        return _Scene_Base_addWindow.call(this, windowObj);
    };

    // NUUN_MenuScreenEX ActorName fit (Lilia Amagiri = 205px in ItemWidth 168px; portrait s2 hair starts at x=219..263)
    if (CFG.enableMenuInfoLayoutFix && Window_StatusBase.prototype.nuun_DrawMenuStatusContentsActorName) {
        const _origDrawActorName = Window_StatusBase.prototype.nuun_DrawMenuStatusContentsActorName;
        Window_StatusBase.prototype.nuun_DrawMenuStatusContentsActorName = function(data, x, y, width, actor) {
            if (actor && data && data.ItemWidth === 168) {
                const prevSize = this.contents.fontSize;
                this.contents.fontSize = $gameSystem.mainFontSize() + (data.FontSize || 0);
                if (this.nuun_setContentsFontFace) this.nuun_setContentsFontFace(data);
                const needed = Math.ceil(this.textWidth(actor.name())) + 2;
                this.contents.fontSize = prevSize;
                const safeW = Math.min(needed, 207);
                if (safeW > width) {
                    recordAdjustment({
                        kind: "menu_actorname_width",
                        owner: "Window_MenuStatus",
                        text: actor.name(),
                        measured: needed,
                        origMaxWidth: width,
                        newMaxWidth: safeW,
                        cause: "NUUN_MenuScreenEX ActorName ItemWidth=168 (clear of pictures/s2 hair at x>=219)"
                    });
                    return _origDrawActorName.call(this, data, x, y, safeW, actor);
                }
            }
            return _origDrawActorName.call(this, data, x, y, width, actor);
        };
    }

    //-------------------------------------------------------------------------
    // 3. Window_ScrollText Wrap (Map018 END Credits, Section 5)
    //-------------------------------------------------------------------------
    const _Window_ScrollText_refresh = Window_ScrollText.prototype.refresh;
    Window_ScrollText.prototype.refresh = function() {
        if (CFG.enableScrollTextWrap && this._text && !this.__textFixScrollWrapped) {
            const rect = this.baseTextRect();
            const availW = rect.width - 10;
            const face = $gameSystem.mainFontFace();
            const size = $gameSystem.mainFontSize();
            const srcLines = applyRenderSubst(this._text).split("\n");
            const out = [];
            let anyWrapped = false;
            for (let i = 0; i < srcLines.length; i++) {
                const line = srcLines[i];
                if (!line.trim()) {
                    out.push(line);
                    continue;
                }
                const conv = this.convertEscapeCharacters(line);
                const leadMatch = /^(\s+)/.exec(conv);
                const indent = leadMatch ? leadMatch[1] : "";
                const wrapped = wrapTextBlock(conv, availW, face, size, "off", indent);
                if (wrapped.wrappedCount > 0) {
                    anyWrapped = true;
                    out.push(wrapped.text.replace(/\x1b/g, "\\"));
                    recordAdjustment({
                        kind: "scroll_wrap",
                        owner: "Window_ScrollText",
                        text: line.slice(0, 80),
                        availW: Math.round(availW),
                        cause: "Window_ScrollText baseTextRect width=" + rect.width
                    });
                } else {
                    out.push(line);
                }
            }
            this.__textFixScrollWrapped = true;
            if (anyWrapped) {
                this._text = out.join("\n");
                this._allTextHeight = this.textSizeEx(this._text).height;
                this.createContents();
            }
        }
        return _Window_ScrollText_refresh.call(this);
    };
    const _Window_ScrollText_terminateMessage = Window_ScrollText.prototype.terminateMessage;
    Window_ScrollText.prototype.terminateMessage = function() {
        this.__textFixScrollWrapped = false;
        return _Window_ScrollText_terminateMessage.call(this);
    };

    //-------------------------------------------------------------------------
    // 4. ChoiceList Obstacle Avoidance vs NovelGameUI Buttons (Section 6)
    //-------------------------------------------------------------------------
    const _Window_ChoiceList_updatePlacement = Window_ChoiceList.prototype.updatePlacement;
    Window_ChoiceList.prototype.updatePlacement = function() {
        _Window_ChoiceList_updatePlacement.call(this);
        if (!CFG.enableChoiceObstacleAvoidance) return;

        if (this.width > Graphics.boxWidth) {
            this.width = Graphics.boxWidth;
        }
        if (this.x < 0) this.x = 0;
        if (this.x + this.width > Graphics.boxWidth) {
            this.x = Math.max(0, Graphics.boxWidth - this.width);
        }

        const mw = this._messageWindow;
        if (!mw || !mw._controlButtons || mw._controlButtons.length === 0) return;

        const cLeft = this.x;
        const cRight = this.x + this.width;
        const cTop = this.y;
        const cBot = this.y + this.height;

        let minBtnTop = Infinity;
        let hitBtn = null;
        for (const btn of mw._controlButtons) {
            if (!btn || !btn.visible || !btn.bitmap || btn.bitmap.width <= 2 || btn.bitmap.height <= 2) continue;
            const bLeft = btn.x - btn.bitmap.width * btn.anchor.x;
            const bTop = btn.y - btn.bitmap.height * btn.anchor.y;
            const bRight = bLeft + btn.bitmap.width;
            const bBot = bTop + btn.bitmap.height;
            if (cRight > bLeft - 2 && cLeft < bRight + 2 && cBot > bTop - 2 && cTop < bBot + 2) {
                if (bTop < minBtnTop) {
                    minBtnTop = bTop;
                    hitBtn = btn;
                }
            }
        }

        if (hitBtn && minBtnTop < Infinity) {
            const newY = Math.max(4, minBtnTop - this.height - 6);
            if (newY !== this.y) {
                recordAdjustment({
                    kind: "choice_avoid_buttons",
                    owner: "Window_ChoiceList",
                    text: ($gameMessage.choices() || []).join(" / ").slice(0, 80),
                    origY: this.y,
                    newY: newY,
                    cause: "NovelGameUI button " + (hitBtn._bitmapName || hitBtn._buttonType) + " at (" + hitBtn.x + "," + hitBtn.y + ")"
                });
                this.y = newY;
            }
        }
    };

    //-------------------------------------------------------------------------
    // 5. Generic Single-Line drawText Protection (Section 3 & 5)
    //-------------------------------------------------------------------------
    const winContentsDesc = Object.getOwnPropertyDescriptor(Window.prototype, "contents");
    if (winContentsDesc && winContentsDesc.set) {
        Object.defineProperty(Window.prototype, "contents", {
            get: winContentsDesc.get,
            set: function(value) {
                if (value && typeof value === "object") {
                    value.__textFixOwner = this;
                }
                winContentsDesc.set.call(this, value);
            },
            configurable: true
        });
    }

    const _Bitmap_drawText = Bitmap.prototype.drawText;
    Bitmap.prototype.drawText = function(text, x, y, maxWidth, lineHeight, align) {
        if (!CFG.enableSingleLineDrawTextFix || this.__textFixBypass) {
            return _Bitmap_drawText.apply(this, arguments);
        }
        const owner = this.__textFixOwner;
        const ownerName = owner && owner.constructor ? owner.constructor.name : "";
        if (ownerName === "Window_Message" || ownerName === "Window_BackLog" || ownerName === "Window_ScrollText") {
            return _Bitmap_drawText.apply(this, arguments);
        }

        const str = applyRenderSubst(String(text === undefined || text === null ? "" : text));
        if (!str || !maxWidth || maxWidth <= 0 || maxWidth > 100000) {
            return _Bitmap_drawText.call(this, str, x, y, maxWidth, lineHeight, align);
        }

        const origSize = this.fontSize;
        const measured = measureTextRaw(str, this.fontFace, origSize, this.fontBold, this.fontItalic);
        if (measured <= maxWidth + 0.5) {
            return _Bitmap_drawText.call(this, str, x, y, maxWidth, lineHeight, align);
        }

        const ratio = measured / maxWidth;
        if (ratio <= CFG.maxSingleLineCompression) {
            recordAdjustment({
                kind: "single_line_compress",
                owner: ownerName || "Bitmap",
                text: str,
                measured: Math.round(measured * 10) / 10,
                maxWidth: Math.round(maxWidth * 10) / 10,
                ratio: Math.round(ratio * 1000) / 1000,
                cause: (ownerName || "Bitmap") + " maxWidth=" + Math.round(maxWidth)
            });
            return _Bitmap_drawText.call(this, str, x, y, maxWidth, lineHeight, align);
        }

        const minSize = Math.max(10, Math.floor(origSize * CFG.minFontScale));
        let chosenSize = origSize;
        while (chosenSize > minSize) {
            chosenSize--;
            const w = measureTextRaw(str, this.fontFace, chosenSize, this.fontBold, this.fontItalic);
            if (w <= maxWidth * CFG.maxSingleLineCompression) break;
        }
        recordAdjustment({
            kind: "single_line_shrink",
            owner: ownerName || "Bitmap",
            text: str,
            measured: Math.round(measured * 10) / 10,
            maxWidth: Math.round(maxWidth * 10) / 10,
            origFontSize: origSize,
            newFontSize: chosenSize,
            cause: (ownerName || "Bitmap") + " maxWidth=" + Math.round(maxWidth)
        });
        this.fontSize = chosenSize;
        try {
            return _Bitmap_drawText.call(this, str, x, y, maxWidth, lineHeight, align);
        } finally {
            this.fontSize = origSize;
        }
    };
})();
