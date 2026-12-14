import { sheetUrl } from '@/lib/ax-manager/sheetLocation';
import styles from './manager.module.css';

export default function ManagerSheetControls() {
  return (
    <a
      className={styles.sheetExport}
      href={sheetUrl + '/edit'}
      target="_blank"
      rel="noopener noreferrer"
    >
      Google 공유 시트 열기 ↗
    </a>
  );
}
