import {describe, expect, it} from "vitest";
import {BasicLevel, CGChip, Config, DisplayType, getRamSizes, ModelType, RamSize} from "./Config.js";

/**
 * Make a config with the given model, RAM, and Basic level, applying the RAM last so that
 * it isn't corrected by the model change.
 */
function makeConfig(modelType: ModelType, ramSize: RamSize, basicLevel: BasicLevel = BasicLevel.LEVEL2): Config {
    return Config.makeDefault().edit()
        .withModelType(modelType)
        .withBasicLevel(basicLevel)
        .withRamSize(ramSize)
        .build();
}

describe("getRamSizes", () => {
    it("lists each model's sizes", () => {
        expect(getRamSizes(ModelType.MODEL1)).to.eql(
            [RamSize.RAM_4_KB, RamSize.RAM_16_KB, RamSize.RAM_32_KB, RamSize.RAM_48_KB]);
        expect(getRamSizes(ModelType.MODEL3)).to.eql(
            [RamSize.RAM_16_KB, RamSize.RAM_32_KB, RamSize.RAM_48_KB]);
        expect(getRamSizes(ModelType.MODEL4)).to.eql(
            [RamSize.RAM_64_KB, RamSize.RAM_128_KB]);
    });
});

describe("Config.isValid", () => {
    it("accepts the default config", () => {
        expect(Config.makeDefault().isValid()).to.equal(true);
    });

    it("rejects RAM sizes the model never had", () => {
        expect(makeConfig(ModelType.MODEL4, RamSize.RAM_48_KB).isValid()).to.equal(false);
        expect(makeConfig(ModelType.MODEL3, RamSize.RAM_64_KB).isValid()).to.equal(false);
        expect(makeConfig(ModelType.MODEL3, RamSize.RAM_4_KB).isValid()).to.equal(false);
    });

    it("allows compiled Basic with at least 48 KB", () => {
        expect(makeConfig(ModelType.MODEL4, RamSize.RAM_64_KB, BasicLevel.COMPILED).isValid()).to.equal(true);
        expect(makeConfig(ModelType.MODEL3, RamSize.RAM_48_KB, BasicLevel.COMPILED).isValid()).to.equal(true);
    });

    it("rejects compiled Basic with less than 48 KB", () => {
        expect(makeConfig(ModelType.MODEL3, RamSize.RAM_32_KB, BasicLevel.COMPILED).isValid()).to.equal(false);
    });
});

describe("ConfigBuilder.withModelType", () => {
    it("moves to the new model's default RAM when the old size isn't valid", () => {
        const toModel4 = makeConfig(ModelType.MODEL3, RamSize.RAM_48_KB).edit().withModelType(ModelType.MODEL4).build();
        expect(toModel4.ramSize).to.equal(RamSize.RAM_64_KB);

        const toModel3 = makeConfig(ModelType.MODEL4, RamSize.RAM_128_KB).edit().withModelType(ModelType.MODEL3).build();
        expect(toModel3.ramSize).to.equal(RamSize.RAM_48_KB);
    });

    it("keeps a RAM size that the new model shares", () => {
        const toModel1 = makeConfig(ModelType.MODEL3, RamSize.RAM_32_KB).edit().withModelType(ModelType.MODEL1).build();
        expect(toModel1.ramSize).to.equal(RamSize.RAM_32_KB);

        const sameModel = makeConfig(ModelType.MODEL4, RamSize.RAM_128_KB).edit().withModelType(ModelType.MODEL4).build();
        expect(sameModel.ramSize).to.equal(RamSize.RAM_128_KB);
    });

    it("moves to the lower case character generator for a model that only had that one", () => {
        const model1 = makeConfig(ModelType.MODEL1, RamSize.RAM_48_KB).edit().withCGChip(CGChip.ORIGINAL).build();
        for (const modelType of [ModelType.MODEL3, ModelType.MODEL4]) {
            const switched = model1.edit().withModelType(modelType).build();
            expect(switched.cgChip).to.equal(CGChip.LOWER_CASE);
            expect(switched.isValid()).to.equal(true);
        }
        expect(model1.edit().withModelType(ModelType.MODEL1).build().cgChip).to.equal(CGChip.ORIGINAL);
    });
});

describe("Config.deserialize", () => {
    it("fixes the RAM of a saved config that's no longer valid, keeping the rest", () => {
        const saved = Config.makeDefault().edit()
            .withModelType(ModelType.MODEL4)
            .withRamSize(RamSize.RAM_48_KB)
            .withDisplayType(DisplayType.AUTHENTIC)
            .build();
        expect(saved.isValid()).to.equal(false);

        const loaded = Config.deserialize(saved.serialize());
        expect(loaded.ramSize).to.equal(RamSize.RAM_64_KB);
        expect(loaded.displayType).to.equal(DisplayType.AUTHENTIC);
        expect(loaded.isValid()).to.equal(true);
    });

    it("fixes the character generator of a saved later model with the original one, keeping the rest", () => {
        const saved = JSON.stringify({modelType: ModelType.MODEL4, cgChip: CGChip.ORIGINAL, bezel: false});
        const loaded = Config.deserialize(saved);
        expect(loaded.cgChip).to.equal(CGChip.LOWER_CASE);
        expect(loaded.bezel).to.equal(false);
        expect(loaded.isValid()).to.equal(true);
    });
});
