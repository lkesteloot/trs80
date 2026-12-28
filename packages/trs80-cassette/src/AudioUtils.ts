
import {pad} from "./Utils.js";
import {withCommas} from "teamten-ts-utils";

/**
 * Stores a 16-bit audio file.
 */
export class AudioFile {
    // In samples per second.
    rate: number;
    samples: Int16Array;

    // Generic metadata from the file.
    metadata: Map<string,string>;

    constructor(rate: number, samples: Int16Array, metadata = new Map<string,string>()) {
        this.rate = rate;
        this.samples = samples;
        this.metadata = metadata;
    }

    /**
     * Create an empty audio file.
     */
    public static makeEmpty(): AudioFile {
        return new AudioFile(44100, new Int16Array());
    }
}

/**
 * Simple high-pass filter.
 *
 * @param samples samples to filter.
 * @param size size of filter
 * @returns filtered samples.
 */
export function highPassFilter(samples: Int16Array, size: number): Int16Array {
    const out = new Int16Array(samples.length);
    let sum = 0;

    for (let i = 0; i < size; i++) {
        sum += samples[i];

        // Subtract out the average of the last "size" samples (to estimate local DC component).
        out[i] = clampToInt16(samples[i] - sum / size);
    }
    for (let i = size; i < samples.length; i++) {
        sum += samples[i] - samples[i - size];

        // Subtract out the average of the last "size" samples (to estimate local DC component).
        out[i] = clampToInt16(samples[i] - sum / size);
    }

    return out;
}

/**
 * High-pass filter like highPassFilter(), but subtracts the average of the samples on both sides of each sample. The
 * average doesn't lag behind the signal, so it can follow a much faster drift.
 *
 * @param samples samples to filter.
 * @param size number of samples to average (rounded to an odd number).
 */
export function centeredHighPassFilter(samples: Int16Array, size: number): Int16Array {
    const out = new Int16Array(samples.length);
    const halfSize = Math.round(size/2);
    const count = 2*halfSize + 1;
    let sum = 0;

    // Past either end of the audio is silence.
    for (let i = 0; i < Math.min(halfSize, samples.length); i++) {
        sum += samples[i];
    }
    for (let i = 0; i < samples.length; i++) {
        if (i + halfSize < samples.length) {
            sum += samples[i + halfSize];
        }
        if (i - halfSize - 1 >= 0) {
            sum -= samples[i - halfSize - 1];
        }
        out[i] = clampToInt16(samples[i] - sum/count);
    }

    return out;
}

/**
 * @param frame the frame number to be described as a timestamp.
 * @param hz number of frames per second in original recording.
 * @param brief omit hour if zero, omit milliseconds and frame itself.
 */
export function frameToTimestamp(frame: number, hz: number, brief?: boolean) {
    const time = frame / hz;

    let ms = Math.floor(time * 1000);
    let sec = Math.floor(ms / 1000);
    ms -= sec * 1000;
    let min = Math.floor(sec / 60);
    sec -= min * 60;
    const hour = Math.floor(min / 60);
    min -= hour * 60;

    if (brief) {
        return (hour !== 0 ? hour + ":" + pad(min, 10, 2) : min) + ":" + pad(sec, 10, 2);
    } else {
        return hour + ":" + pad(min, 10, 2) + ":" + pad(sec, 10, 2) + "." + pad(ms, 10, 3) + " (frame " + withCommas(frame) + ")";
    }
}

/**
 * @param frame the frame duration to be described as a string.
 * @param hz number of frames per second in original recording.
 */
export function frameDurationToString(frame: number, hz: number) {
    const time = frame / hz;

    let us = Math.floor(time * 1000000);
    let sec = Math.floor(us / 1000000);
    us -= sec * 1000000;
    let min = Math.floor(sec / 60);
    sec -= min * 60;
    const hour = Math.floor(min / 60);
    min -= hour * 60;

    return (hour !== 0 ? hour + ":" + pad(min, 10, 2) : min) + ":" + pad(sec, 10, 2) + "." +
        withCommas(pad(us, 10, 6)) + " (" + withCommas(frame) + " frame" + (frame === 1 ? "" : "s") + ")";
}

/**
 * Return the total number of audio samples in the list of audio samples.
 */
export function totalAudioSamples(samplesList: Int16Array[]): number {
    return samplesList.reduce((sum, samples) => sum + samples.length, 0);
}

/**
 * Concatenate a list of audio samples into one.
 */
export function concatAudio(samplesList: Int16Array[]): Int16Array {
    const length = totalAudioSamples(samplesList);
    const allSamples = new Int16Array(length);

    let offset = 0;
    for (const samples of samplesList) {
        allSamples.set(samples, offset);
        offset += samples.length;
    }

    return allSamples;
}

/**
 * Clamp the number to the range of signed 16-bit int.
 */
export function clampToInt16(x: number): number {
    return Math.max(Math.min(Math.round(x), 32767), -32768);
}

/**
 * Generate a certain amount of silence.
 */
export function makeSilence(seconds: number, sampleRate: number): Int16Array {
    return new Int16Array(Math.round(seconds*sampleRate));
}
