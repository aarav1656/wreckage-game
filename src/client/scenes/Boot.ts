/**
 * WRECKAGE — Boot scene (spec §3 scene table): "Loads atlas manifest, sets
 * pixel-art render mode, fixed pipeline config." All art is procedural
 * (built in Preloader), so Boot's job is just render-mode setup before
 * handing off.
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
