import React, { useEffect } from 'react';
import { useLocation } from 'react-router-dom';
import useRouteLoader from '../../hooks/useRouteLoader';

/**
 * Component to trigger route loading animation
 * Must be placed inside BrowserRouter
 */
const RouteLoaderTrigger: React.FC = () => {
  useRouteLoader();
  const location = useLocation();

  useEffect(() => {
    window.dispatchEvent(new CustomEvent('olovely:route-change', { detail: location.pathname }));
  }, [location.pathname]);

  return null;
};

export default RouteLoaderTrigger;
