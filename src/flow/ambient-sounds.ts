// Adapted from Flow, src/lib/ambient-sounds.ts
/**
 * Procedural ambient sounds for Zen Mode.
 *
 * Brown noise is intentionally simple and steady. Rain and fireplace avoid the
 * harsh "filtered static plus random clicks" shape by using quieter beds,
 * narrow transient envelopes, stereo placement, and conservative scheduling.
 */
function whiteNoiseBuffer(ctx: AudioContext, seconds: number) {
    const length = Math.floor(ctx.sampleRate * seconds);
    const buffer = ctx.createBuffer(2, length, ctx.sampleRate);
    for (let channel = 0; channel < 2; channel++) {
        const data = buffer.getChannelData(channel);
        for (let i = 0; i < length; i++) {
            data[i] = Math.random() * 2 - 1;
        }
    }
    return buffer;
}
function brownNoiseBuffer(ctx: AudioContext, seconds: number) {
    const length = Math.floor(ctx.sampleRate * seconds);
    const buffer = ctx.createBuffer(2, length, ctx.sampleRate);
    for (let channel = 0; channel < 2; channel++) {
        const data = buffer.getChannelData(channel);
        let last = 0;
        for (let i = 0; i < length; i++) {
            last = (last + 0.02 * (Math.random() * 2 - 1)) / 1.02;
            data[i] = last * 3.5;
        }
    }
    return buffer;
}
function safeStop(node: AudioBufferSourceNode | null) {
    if (!node)
        return;
    try {
        node.stop();
    }
    catch {
        // Already stopped.
    }
    node.disconnect();
}
function createMaster(ctx: AudioContext) {
    const gain = ctx.createGain();
    gain.gain.value = 0;
    gain.connect(ctx.destination);
    return gain;
}
function createLoopingSource(ctx: AudioContext, buffer: AudioBuffer, target: AudioNode, playbackRate = 1) {
    const source = ctx.createBufferSource();
    source.buffer = buffer;
    source.loop = true;
    source.playbackRate.value = playbackRate;
    source.connect(target);
    source.start();
    return source;
}
function createBrownNoise(ctx: AudioContext) {
    let source1: AudioBufferSourceNode | null = null;
    let source2: AudioBufferSourceNode | null = null;
    const masterGain = createMaster(ctx);
    const low = ctx.createBiquadFilter();
    low.type = "lowpass";
    low.frequency.value = 340;
    low.Q.value = 0.45;
    low.connect(masterGain);
    const warmthGain = ctx.createGain();
    warmthGain.gain.value = 0.28;
    warmthGain.connect(masterGain);
    const warmth = ctx.createBiquadFilter();
    warmth.type = "lowpass";
    warmth.frequency.value = 620;
    warmth.Q.value = 0.55;
    warmth.connect(warmthGain);
    return {
        start() {
            if (source1)
                return;
            source1 = createLoopingSource(ctx, brownNoiseBuffer(ctx, 7), low);
            source2 = createLoopingSource(ctx, brownNoiseBuffer(ctx, 6), warmth);
        },
        stop() {
            safeStop(source1);
            safeStop(source2);
            source1 = null;
            source2 = null;
        },
        setVolume(value: number) {
            masterGain.gain.setTargetAtTime(value, ctx.currentTime, 0.08);
        },
    };
}
function createRainSound(ctx: AudioContext) {
    let running = false;
    let bed: AudioBufferSourceNode | null = null;
    let hiss: AudioBufferSourceNode | null = null;
    let mist: AudioBufferSourceNode | null = null;
    let timer: number | null = null;
    const masterGain = createMaster(ctx);
    const bedGain = ctx.createGain();
    bedGain.gain.value = 0.34;
    bedGain.connect(masterGain);
    const bedFilter = ctx.createBiquadFilter();
    bedFilter.type = "bandpass";
    bedFilter.frequency.value = 950;
    bedFilter.Q.value = 0.42;
    bedFilter.connect(bedGain);
    const hissGain = ctx.createGain();
    hissGain.gain.value = 0.18;
    hissGain.connect(masterGain);
    const hissFilter = ctx.createBiquadFilter();
    hissFilter.type = "highpass";
    hissFilter.frequency.value = 2400;
    hissFilter.Q.value = 0.25;
    hissFilter.connect(hissGain);
    const mistGain = ctx.createGain();
    mistGain.gain.value = 0.08;
    mistGain.connect(masterGain);
    const mistFilter = ctx.createBiquadFilter();
    mistFilter.type = "lowpass";
    mistFilter.frequency.value = 5200;
    mistFilter.Q.value = 0.2;
    mistFilter.connect(mistGain);
    function playDrop() {
        if (!running)
            return;
        const duration = 0.018 + Math.random() * 0.035;
        const length = Math.floor(ctx.sampleRate * duration);
        const buffer = ctx.createBuffer(1, length, ctx.sampleRate);
        const data = buffer.getChannelData(0);
        for (let i = 0; i < length; i++) {
            const t = i / length;
            const attack = Math.min(1, t / 0.12);
            const decay = Math.pow(1 - t, 2.8);
            data[i] = (Math.random() * 2 - 1) * attack * decay;
        }
        const source = ctx.createBufferSource();
        source.buffer = buffer;
        const filter = ctx.createBiquadFilter();
        filter.type = "bandpass";
        filter.frequency.value = 1200 + Math.random() * 2600;
        filter.Q.value = 2.5 + Math.random() * 3;
        const gain = ctx.createGain();
        gain.gain.value = 0.018 + Math.random() * 0.035;
        const pan = ctx.createStereoPanner();
        pan.pan.value = Math.random() * 1.8 - 0.9;
        source.connect(filter);
        filter.connect(gain);
        gain.connect(pan);
        pan.connect(masterGain);
        source.start();
        source.onended = () => {
            source.disconnect();
            filter.disconnect();
            gain.disconnect();
            pan.disconnect();
        };
        timer = setTimeout(playDrop, 55 + Math.random() * 210);
    }
    return {
        start() {
            if (running)
                return;
            running = true;
            bed = createLoopingSource(ctx, whiteNoiseBuffer(ctx, 8), bedFilter, 0.83);
            hiss = createLoopingSource(ctx, whiteNoiseBuffer(ctx, 7), hissFilter, 1.07);
            mist = createLoopingSource(ctx, whiteNoiseBuffer(ctx, 9), mistFilter, 0.62);
            playDrop();
        },
        stop() {
            running = false;
            safeStop(bed);
            safeStop(hiss);
            safeStop(mist);
            bed = null;
            hiss = null;
            mist = null;
            if (timer)
                clearTimeout(timer);
            timer = null;
        },
        setVolume(value: number) {
            masterGain.gain.setTargetAtTime(value, ctx.currentTime, 0.08);
        },
    };
}
function createFireplace(ctx: AudioContext) {
    let running = false;
    let emberBed: AudioBufferSourceNode | null = null;
    let flameBody: AudioBufferSourceNode | null = null;
    let crackleTimer: number | null = null;
    let popTimer: number | null = null;
    const masterGain = createMaster(ctx);
    const emberGain = ctx.createGain();
    emberGain.gain.value = 0.22;
    emberGain.connect(masterGain);
    const emberFilter = ctx.createBiquadFilter();
    emberFilter.type = "lowpass";
    emberFilter.frequency.value = 190;
    emberFilter.Q.value = 0.6;
    emberFilter.connect(emberGain);
    const flameGain = ctx.createGain();
    flameGain.gain.value = 0.13;
    flameGain.connect(masterGain);
    const flameFilter = ctx.createBiquadFilter();
    flameFilter.type = "bandpass";
    flameFilter.frequency.value = 520;
    flameFilter.Q.value = 0.55;
    flameFilter.connect(flameGain);
    function playCrackle() {
        if (!running)
            return;
        const duration = 0.012 + Math.random() * 0.026;
        const length = Math.floor(ctx.sampleRate * duration);
        const buffer = ctx.createBuffer(1, length, ctx.sampleRate);
        const data = buffer.getChannelData(0);
        for (let i = 0; i < length; i++) {
            const t = i / length;
            const envelope = Math.sin((Math.PI * Math.min(t, 0.28)) / 0.28) * Math.pow(1 - t, 4);
            data[i] = (Math.random() * 2 - 1) * envelope;
        }
        const source = ctx.createBufferSource();
        source.buffer = buffer;
        const filter = ctx.createBiquadFilter();
        filter.type = "bandpass";
        filter.frequency.value = 1600 + Math.random() * 1800;
        filter.Q.value = 4 + Math.random() * 4;
        const gain = ctx.createGain();
        gain.gain.value = 0.025 + Math.random() * 0.055;
        const pan = ctx.createStereoPanner();
        pan.pan.value = Math.random() * 1.2 - 0.6;
        source.connect(filter);
        filter.connect(gain);
        gain.connect(pan);
        pan.connect(masterGain);
        source.start();
        source.onended = () => {
            source.disconnect();
            filter.disconnect();
            gain.disconnect();
            pan.disconnect();
        };
        crackleTimer = setTimeout(playCrackle, 140 + Math.random() * 520);
    }
    function playSoftPop() {
        if (!running)
            return;
        const duration = 0.04 + Math.random() * 0.05;
        const length = Math.floor(ctx.sampleRate * duration);
        const buffer = ctx.createBuffer(1, length, ctx.sampleRate);
        const data = buffer.getChannelData(0);
        const frequency = 95 + Math.random() * 70;
        for (let i = 0; i < length; i++) {
            const t = i / length;
            const tone = Math.sin((2 * Math.PI * frequency * i) / ctx.sampleRate);
            const noise = Math.random() * 2 - 1;
            data[i] = (tone * 0.55 + noise * 0.45) * Math.pow(1 - t, 3.2);
        }
        const source = ctx.createBufferSource();
        source.buffer = buffer;
        const filter = ctx.createBiquadFilter();
        filter.type = "lowpass";
        filter.frequency.value = 900;
        const gain = ctx.createGain();
        gain.gain.value = 0.035 + Math.random() * 0.05;
        source.connect(filter);
        filter.connect(gain);
        gain.connect(masterGain);
        source.start();
        source.onended = () => {
            source.disconnect();
            filter.disconnect();
            gain.disconnect();
        };
        popTimer = setTimeout(playSoftPop, 1800 + Math.random() * 4200);
    }
    return {
        start() {
            if (running)
                return;
            running = true;
            emberBed = createLoopingSource(ctx, brownNoiseBuffer(ctx, 8), emberFilter);
            flameBody = createLoopingSource(ctx, brownNoiseBuffer(ctx, 7), flameFilter);
            playCrackle();
            playSoftPop();
        },
        stop() {
            running = false;
            safeStop(emberBed);
            safeStop(flameBody);
            emberBed = null;
            flameBody = null;
            if (crackleTimer)
                clearTimeout(crackleTimer);
            if (popTimer)
                clearTimeout(popTimer);
            crackleTimer = null;
            popTimer = null;
        },
        setVolume(value: number) {
            masterGain.gain.setTargetAtTime(value, ctx.currentTime, 0.08);
        },
    };
}
export { createBrownNoise, createRainSound, createFireplace };
