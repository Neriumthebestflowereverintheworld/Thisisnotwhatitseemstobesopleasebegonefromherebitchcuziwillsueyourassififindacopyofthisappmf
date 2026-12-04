declare module "des.js" {
  export class DES {
    constructor(options: { key: ArrayLike<number> | string; type: "encrypt" | "decrypt"; padding?: boolean });
    update(data: ArrayLike<number>): number[];
    final(): number[];
  }
}
