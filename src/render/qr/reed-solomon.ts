const FIELD_POLYNOMIAL = 0x11d;

/** Multiplies two elements of GF(2⁸) reduced by x⁸ + x⁴ + x³ + x² + 1, ISO/IEC 18004:2015 §7.5.2. */
export function computeFieldProduct(left: number, right: number): number {
  let product = 0;
  for (let bit = 7; bit >= 0; bit--) {
    product = (product << 1) ^ ((product >>> 7) * FIELD_POLYNOMIAL);
    product ^= ((right >>> bit) & 1) * left;
  }
  return product;
}

/** The generator polynomial (x − α⁰)(x − α¹)…(x − αⁿ⁻¹), its coefficients highest degree first with the leading 1 dropped. */
export function computeGeneratorPolynomial(degree: number): Uint8Array {
  const coefficients = new Uint8Array(degree);
  coefficients[degree - 1] = 1;
  let root = 1;
  for (let step = 0; step < degree; step++) {
    for (let index = 0; index < degree; index++) {
      coefficients[index] = computeFieldProduct(coefficients[index] ?? 0, root) ^ (coefficients[index + 1] ?? 0);
    }
    root = computeFieldProduct(root, 0x02);
  }
  return coefficients;
}

/** The error correction codewords of one block: the remainder of data(x) · xⁿ divided by the generator polynomial. */
export function computeErrorCorrection(data: Uint8Array, generator: Uint8Array): Uint8Array {
  const remainder = new Uint8Array(generator.length);
  for (const codeword of data) {
    const factor = codeword ^ (remainder[0] ?? 0);
    remainder.copyWithin(0, 1);
    remainder[remainder.length - 1] = 0;
    generator.forEach((coefficient, index) => {
      remainder[index] = (remainder[index] ?? 0) ^ computeFieldProduct(coefficient, factor);
    });
  }
  return remainder;
}
