import React from 'react';
import SearchField from './SearchField';
import { useIsDesktop } from './useIsDesktop';
import './ListPage.css';

interface ListTopProps {
  title: string;
  // "12 members", or "2 of 12 members". Undefined while they load.
  count: string | undefined;
  // On desktop, after the count under the title.
  about?: string;
  // On desktop beside the title, on phones beside the count.
  action?: React.ReactNode;
  // Beside the search.
  filter?: React.ReactNode;
  search: React.ComponentProps<typeof SearchField>;
}

// The top of a list: its title, how many there are, and the search.
const ListTop: React.FC<ListTopProps> = ({ title, count, about, action, filter, search }) => {
  const isDesktop = useIsDesktop();
  const counted = <span role="status" className="nl-card__meta">{count}{count && isDesktop && about}</span>;

  if (!isDesktop) {
    return (
      <>
        {/* The header has it too. */}
        <h1 className="nl-visually-hidden">{title}</h1>
        <div className="nl-list__search"><SearchField {...search} />{filter}</div>
        <div className="nl-list__count">{counted}{action}</div>
      </>
    );
  }
  return (
    <>
      <div className="nl-list__heading">
        <div>
          <h1 className="nl-list__title">{title}</h1>
          {counted}
        </div>
        {action}
      </div>
      <div className="nl-list__search">
        <SearchField {...search} />
        {filter}
      </div>
    </>
  );
};

export default ListTop;
