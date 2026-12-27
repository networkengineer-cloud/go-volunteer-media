import React, { useLayoutEffect, useRef } from 'react';

const WordText: React.FC<{ text: DocumentFragment }> = ({ text }) => {
  const ref = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    // A copy, as it can be on the page and full screen.
    ref.current!.replaceChildren(text.cloneNode(true));
  }, [text]);
  return <div ref={ref} className="nl-word" />;
};

export default WordText;
