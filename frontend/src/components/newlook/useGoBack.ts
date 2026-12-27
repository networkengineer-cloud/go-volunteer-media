import { useLocation, useNavigate } from 'react-router-dom';

// Goes back to wherever the person came from, or to `otherwise` if they opened
// the page directly.
export function useGoBack() {
  const navigate = useNavigate();
  const { key } = useLocation();
  return (otherwise: string) => {
    // The router numbers its entries. A page that replaced its own address is still the first.
    const openedDirectly = key === 'default' || window.history.state?.idx === 0;
    if (openedDirectly) navigate(otherwise, { replace: true });
    else navigate(-1);
  };
}
