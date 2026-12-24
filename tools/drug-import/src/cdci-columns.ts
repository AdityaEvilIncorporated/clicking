// Every file and column name of the CDCI flat file package, in one place.
//
// As in the release of 15 December 2026, the first one we have seen. Every column here must be
// there: if NRCeS renames one, the import stops and shows the headings it found, and this file is
// the only place to correct. Names are compared without case, spaces, dashes and underscores.

export const CDCI_FILES = {
  substance: {
    label: 'Substance Master',
    file: /substance/i,
    columns: { id: 'Identifier', name: 'Substance Name' },
  },
  generic: {
    label: 'Generic Master',
    file: /generic/i,
    columns: {
      id: 'Identifier',
      name: 'Generic Name',
      /** Several ids with + between them for a combination. */
      substance: 'Substance Identifier',
      form: 'Dose Form',
    },
  },
  brand: {
    label: 'Brand Master',
    file: /brand/i,
    columns: {
      id: 'Identifier',
      /** With strength and form: "Safedox 200 mg film-coated oral tablet". */
      name: 'Brand Name',
      product: 'Product Identifier',
      supplier: 'Supplier Identifier',
      generic: 'Generic Identifier',
    },
  },
  product: {
    label: 'Product Master',
    file: /product/i,
    /** The name on the pack: "Safedox". */
    columns: { id: 'Identifier', name: 'Product Name' },
  },
  supplier: {
    label: 'Supplier Master',
    file: /supplier/i,
    columns: { id: 'Identifier', name: 'Supplier Name' },
  },
  form: {
    label: 'Drug Form Master',
    file: /form/i,
    columns: { id: 'Identifier', name: 'Dose Form' },
  },
} as const satisfies Record<
  string,
  { label: string; file: RegExp; columns: Record<string, string> }
>;

export type CdciFile = keyof typeof CDCI_FILES;

/** In the package but not needed: a route is already part of the form. */
export const IGNORED_FILES = /route/i;
