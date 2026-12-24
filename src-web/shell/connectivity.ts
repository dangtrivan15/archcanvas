import { useConnectivityStore } from '@/store/connectivityStore';
import { getServiceWorkerSignals, subscribeServiceWorker } from './serviceWorker';

/**
 * Starts feeding the connectivity store: what the browser reports now, then its online and offline events and the
 * service worker's signals. Returns the function that stops it.
 */
export function watchConnectivity(): () => void {
  const setOnline = () => useConnectivityStore.setState({ online: true });
  const setOffline = () => useConnectivityStore.setState({ online: false });
  useConnectivityStore.setState({ online: navigator.onLine !== false, ...getServiceWorkerSignals() });
  window.addEventListener('online', setOnline);
  window.addEventListener('offline', setOffline);
  const unsubscribe = subscribeServiceWorker((s) =>
    useConnectivityStore.setState({ startedFromCache: s.startedFromCache, updateWaiting: s.updateWaiting }),
  );
  return () => {
    window.removeEventListener('online', setOnline);
    window.removeEventListener('offline', setOffline);
    unsubscribe();
  };
}
