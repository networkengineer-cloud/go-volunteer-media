import React, { useLayoutEffect, useRef } from 'react';

// className is for today's look, which has styles of its own for it.
const WordText: React.FC<{ text: DocumentFragment; className?: string }> = ({ text, className = 'nl-word' }) => {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    // A copy, as it can be on the page and full screen.
    ref.current!.replaceChildren(text.cloneNode(true));
  }, [text]);

  // Links within the text, like a table of contents. The browser would go to
  // the other copy.
  const follow = (e: React.MouseEvent) => {
    const href = (e.target as Element).closest('a')?.getAttribute('href');
    if (!href?.startsWith('#')) return;
    e.preventDefault();
    [...ref.current!.querySelectorAll('[id]')].find(({ id }) => id === href.slice(1))?.scrollIntoView();
  };
  return <div ref={ref} className={className} onClick={follow} />;
};

export default WordText;
