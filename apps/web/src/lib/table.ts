import {
  createSortedRowModel,
  rowSortingFeature,
  sortFn_alphanumeric,
  sortFn_datetime,
  sortFn_text,
  tableFeatures,
} from "@tanstack/react-table";

/**
 * The single TanStack Table v9 feature set used by every app table: the core
 * row model (always included) plus client-side sorting. Declared once at
 * module scope so it stays stable across renders and every column definition
 * shares one `typeof features` type. v9 makes features opt-in and
 * tree-shakable, so no other table capability ships.
 */
export const tableFeaturesForSorting = tableFeatures({
  rowSortingFeature,
  sortedRowModel: createSortedRowModel(),
  sortFns: {
    alphanumeric: sortFn_alphanumeric,
    text: sortFn_text,
    datetime: sortFn_datetime,
  },
});

export type TableFeaturesForSorting = typeof tableFeaturesForSorting;
