import type { ReactNode } from 'react';
import { SearchInput } from '../components/input/search-input';
import { PageChrome } from './page-chrome';

interface Props {
  placeholder: string;
  /** Controls drawn beside the field in both places, such as a filter select. */
  filters?: ReactNode;
  value: string;
  onChange: (value: string) => void;
}

/**
 * A list page's search: in the header's actions slot, at its right, from `md`; below that the
 * header has no room beside the breadcrumb, so the field drops into the page above the list.
 * Both render one controlled value, and only one is ever displayed.
 */
export function PageSearch({ placeholder, filters, value, onChange }: Props) {
  return (
    <>
      <PageChrome
        actions={
          <div className="hidden items-center gap-2 md:flex">
            {filters}
            <SearchInput
              className="w-64"
              placeholder={placeholder}
              value={value}
              onChange={(event) => onChange(event.target.value)}
            />
          </div>
        }
      />
      <div className="space-y-2 px-6 pt-4 md:hidden">
        <SearchInput
          className="w-full"
          placeholder={placeholder}
          value={value}
          onChange={(event) => onChange(event.target.value)}
        />
        {filters}
      </div>
    </>
  );
}
