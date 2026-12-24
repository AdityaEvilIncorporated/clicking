// Every file and column name of the CDCI flat files package, in one place.
//
// NOT CONFIRMED: NRCeS publishes the names of the seven files but not their columns. These are the
// names we expect. When the owner's download arrives, compare its headings with this file and
// correct it here only. Until a heading matches, the import stops and shows the headings it found.
// Names are compared without case, spaces, dashes and underscores.

export interface ColumnSpec {
  /** Accepted headings, best first. */
  names: readonly string[];
  required: boolean;
}
const need = (...names: string[]): ColumnSpec => ({ names, required: true });
const maybe = (...names: string[]): ColumnSpec => ({ names, required: false });

const ACTIVE = maybe('Active', 'Is Active', 'Status');

export const CDCI_FILES = {
  substance: {
    label: 'Substance Master',
    file: /substance/i,
    columns: {
      id: need('Substance Id', 'Substance Code', 'Id', 'Code'),
      name: need('Substance Name', 'Substance', 'Name', 'Term'),
      active: ACTIVE,
    },
  },
  generic: {
    label: 'Generic Master',
    file: /generic/i,
    columns: {
      id: need('Generic Id', 'Generic Code', 'Id', 'Code'),
      name: need('Generic Name', 'Generic', 'Name', 'Term'),
      /** One id, several ids in one cell, or one line per substance. */
      substance: need('Substance Id', 'Substance Ids', 'Substance Code', 'Substance Codes'),
      form: maybe('Drug Form Id', 'Drug Form Code', 'Form Id', 'Form Code'),
      active: ACTIVE,
    },
  },
  brand: {
    label: 'Brand Master',
    file: /brand/i,
    columns: {
      id: need('Brand Id', 'Brand Code', 'Id', 'Code'),
      name: need('Brand Name', 'Brand', 'Name', 'Term'),
      generic: need('Generic Id', 'Generic Code'),
      product: maybe('Product Name Id', 'Product Id', 'Product Name Code', 'Product Code'),
      supplier: maybe('Supplier Id', 'Supplier Code'),
      active: ACTIVE,
    },
  },
  product: {
    label: 'Product Name Master',
    file: /product/i,
    columns: {
      id: need('Product Name Id', 'Product Id', 'Product Name Code', 'Product Code', 'Id', 'Code'),
      name: need('Product Name', 'Name', 'Term'),
    },
  },
  supplier: {
    label: 'Supplier Master',
    file: /supplier/i,
    columns: {
      id: need('Supplier Id', 'Supplier Code', 'Id', 'Code'),
      name: need('Supplier Name', 'Supplier', 'Name', 'Term'),
    },
  },
  form: {
    label: 'Drug Form Master',
    file: /form/i,
    columns: {
      id: need('Drug Form Id', 'Drug Form Code', 'Form Id', 'Form Code', 'Id', 'Code'),
      name: need('Drug Form Name', 'Drug Form', 'Form Name', 'Name', 'Term'),
    },
  },
} as const satisfies Record<
  string,
  { label: string; file: RegExp; columns: Record<string, ColumnSpec> }
>;

export type CdciFile = keyof typeof CDCI_FILES;

/** In the package but not needed: a route is already part of the form. */
export const IGNORED_FILES = /route/i;
