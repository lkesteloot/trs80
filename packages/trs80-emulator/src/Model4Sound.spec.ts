import {describe, expect, it} from "vitest";
import {CassettePlayer} from "./CassettePlayer.js";
import {Config, ModelType} from "./Config.js";
import {Keyboard} from "./Keyboard.js";
import {SoundPlayer} from "./SoundPlayer.js";
import {Trs80} from "./Trs80.js";
import {Trs80Screen} from "./Trs80Screen.js";

// Tests for the Model 4's speaker, which bit 0 of ports 0x90 to 0x93 drives.

/**
 * One call to the sound player's setAudioValue().
 */
interface AudioSample {
    left: number;
    right: number;
    tStateCount: number;
    clockHz: number;
}

/**
 * A sound player that records the audio values it's given.
 */
class RecordingSoundPlayer implements SoundPlayer {
    public readonly samples: AudioSample[] = [];

    /**
     * Record the value.
     */
    setAudioValue(left: number, right: number, tStateCount: number, clockHz: number): void {
        this.samples.push({left, right, tStateCount, clockHz});
    }

    /**
     * Ignore the floppy motor.
     */
    setFloppyMotorOn(motorOn: boolean): void {
        // Nothing.
    }

    /**
     * Ignore head moves.
     */
    trackMoved(moveCount: number): void {
        // Nothing.
    }
}

/**
 * Make a machine of the given model, reset, with a recording sound player.
 */
function makeMachine(modelType: ModelType): {trs80: Trs80, soundPlayer: RecordingSoundPlayer} {
    const config = Config.makeDefault().edit().withModelType(modelType).build();
    const soundPlayer = new RecordingSoundPlayer();
    const trs80 = new Trs80(config, new Trs80Screen(), new Keyboard(), new CassettePlayer(), soundPlayer);
    trs80.reset();
    soundPlayer.samples.length = 0;
    return {trs80, soundPlayer};
}

describe("Model 4 sound", () => {
    it("sends bit 0 of ports 0x90 to 0x93 to the sound player", () => {
        const {trs80, soundPlayer} = makeMachine(ModelType.MODEL4);
        trs80.writePort(0x90, 0x01);
        trs80.writePort(0x91, 0x00);
        trs80.writePort(0x92, 0xFF);
        trs80.writePort(0x93, 0xFE);
        expect(soundPlayer.samples.map(s => [s.left, s.right])).to.eql([[1, 1], [-1, -1], [1, 1], [-1, -1]]);
        expect(soundPlayer.samples.every(s => s.clockHz === trs80.clockHz)).to.be.true;
    });

    it("passes the time of the write", () => {
        const {trs80, soundPlayer} = makeMachine(ModelType.MODEL4);
        trs80.tStateCount = 12345;
        trs80.writePort(0x90, 0x01);
        expect(soundPlayer.samples[0]?.tStateCount).to.equal(12345);
    });

    it("ignores the ports on a Model III", () => {
        const {trs80, soundPlayer} = makeMachine(ModelType.MODEL3);
        trs80.writePort(0x90, 0x01);
        trs80.writePort(0x93, 0x00);
        expect(soundPlayer.samples).to.eql([]);
    });
});
