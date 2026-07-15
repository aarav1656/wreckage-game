/**
 * WRECKAGE — Boot scene (spec §3 scene table): sets pixel-art render mode
 * and fixed pipeline config, then hands off to Preloader (which loads the
 * rich art pack + bakes procedural chip textures).
 */
import * as Phaser from "phaser";

export class Boot extends Phaser.Scene {
  constructor() {
    super("Boot");
  }

  create(): void {
    this.cameras.main.roundPixels = true;
    this.scene.start("Preloader");
  }
}
