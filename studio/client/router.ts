import type {MouseEvent} from 'react';
import {useEffect, useState} from 'react';

export const navigateTo = (path: string): void => {
  if (window.location.pathname === path) {
    return;
  }
  window.history.pushState({}, '', path);
  window.dispatchEvent(new PopStateEvent('popstate'));
};

export const handleAppLink = (
  event: MouseEvent<HTMLAnchorElement>,
  path: string,
): void => {
  if (
    event.button !== 0 ||
    event.metaKey ||
    event.ctrlKey ||
    event.shiftKey ||
    event.altKey
  ) {
    return;
  }
  event.preventDefault();
  navigateTo(path);
};

export const useAppPath = (): string => {
  const [path, setPath] = useState(() => window.location.pathname);

  useEffect(() => {
    const onPopState = (): void => {
      setPath(window.location.pathname);
    };
    window.addEventListener('popstate', onPopState);
    return () => {
      window.removeEventListener('popstate', onPopState);
    };
  }, []);

  return path;
};
