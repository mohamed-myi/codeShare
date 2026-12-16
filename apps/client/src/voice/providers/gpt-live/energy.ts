export class Energy {
  private voiced = 0;
  private quiet = 0;
  private active = false;
  private edge: (value: boolean) => void;
  constructor(edge: (value: boolean) => void) {
    this.edge = edge;
  }
  frame(rms: number) {
    this.voiced = rms >= 0.015 ? this.voiced + 1 : 0;
    this.quiet = rms < 0.015 ? this.quiet + 1 : 0;
    if (!this.active && this.voiced === 2) {
      this.active = true;
      this.edge(true);
    }
    if (this.active && this.quiet === 10) {
      this.active = false;
      this.edge(false);
    }
  }
}
