import React from 'react';
import { AnimatePresence, motion } from 'motion/react';
import { WifiOff } from 'lucide-react';
import { useDevicePlatform } from '../hooks/useDevicePlatform';
import { useOnlineStatus } from '../hooks/useOnlineStatus';

export const OfflineIndicator: React.FC = () => {
  const isOnline = useOnlineStatus();
  const { isIOS } = useDevicePlatform();

  return (
    <AnimatePresence>
      {!isOnline && (
        <motion.div
          initial={{ opacity: 0, y: -14, scale: 0.96 }}
          animate={{ opacity: 1, y: 0, scale: 1 }}
          exit={{ opacity: 0, y: -12, scale: 0.96 }}
          transition={{ duration: 0.22, ease: [0.16, 1, 0.3, 1] }}
          className={`fixed top-[calc(0.75rem+env(safe-area-inset-top,0px))] left-1/2 -translate-x-1/2 z-50 max-w-[calc(100vw-1.5rem)] flex items-center gap-2 border border-[#D6C3B0] dark:border-[#7A4928] bg-[#FAF7F3]/95 dark:bg-[#261912]/95 backdrop-blur-md px-3.5 sm:px-4 py-2 text-[11px] sm:text-xs font-semibold text-[#4A2C1D] dark:text-[#F5ECE3] shadow-lg whitespace-nowrap truncate ${
            isIOS ? 'rounded-2xl' : 'rounded-full'
          }`}
        >
          <WifiOff className="h-3.5 w-3.5 shrink-0" />
          <span className="truncate">Offline Mode · Playing from App Vault</span>
        </motion.div>
      )}
    </AnimatePresence>
  );
};
