import { useEffect, useRef } from 'react';
import { CloseIcon, InfoIcon } from './Icons';

interface Props {
  open: boolean;
  onClose: () => void;
  feedVersion: string;
  attribution: string[];
}

const GTFS_URL = 'https://github.com/wensimehrp/chinese-railway-gtfs';
const CC_BY_URL = 'https://creativecommons.org/licenses/by/4.0/';
const OSM_URL = 'https://www.openstreetmap.org/copyright';
const OPENFREEMAP_URL = 'https://openfreemap.org/';
const OFFICIAL_URL = 'https://www.12306.cn/index/';

export default function NoticeDialog({ open, onClose, feedVersion, attribution }: Props) {
  const closeRef = useRef<HTMLButtonElement>(null);

  useEffect(() => {
    if (!open) return;
    const previous = document.activeElement as HTMLElement | null;
    const oldOverflow = document.body.style.overflow;
    document.body.style.overflow = 'hidden';
    closeRef.current?.focus();
    return () => {
      document.body.style.overflow = oldOverflow;
      previous?.focus?.();
    };
  }, [open]);

  if (!open) return null;

  return (
    <div
      className="notice-backdrop"
      onMouseDown={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <section
        className="notice-dialog"
        role="dialog"
        aria-modal="true"
        aria-labelledby="notice-title"
        onKeyDown={(e) => {
          if (e.key === 'Escape') {
            e.stopPropagation();
            onClose();
          }
          if (e.key !== 'Tab') return;
          const nodes = Array.from(
            e.currentTarget.querySelectorAll<HTMLElement>('a[href], button:not([disabled]), [tabindex]:not([tabindex="-1"])'),
          ).filter((el) => el.offsetParent !== null);
          if (!nodes.length) return;
          const first = nodes[0];
          const last = nodes[nodes.length - 1];
          if (e.shiftKey && document.activeElement === first) {
            e.preventDefault();
            last.focus();
          } else if (!e.shiftKey && document.activeElement === last) {
            e.preventDefault();
            first.focus();
          }
        }}
      >
        <header className="notice-head">
          <div className="notice-title-wrap">
            <span className="notice-icon"><InfoIcon size={18} /></span>
            <div>
              <h2 id="notice-title">使用须知与数据说明</h2>
              <p>铁道图志 · Rail Atlas</p>
            </div>
          </div>
          <button ref={closeRef} className="icon-btn" onClick={onClose} aria-label="关闭使用须知" title="关闭">
            <CloseIcon size={17} />
          </button>
        </header>

        <div className="notice-body">
          <section className="notice-section">
            <h3>工具定位</h3>
            <p>
              本项目是独立制作的第三方<strong>铁路可视化与出行规划</strong>工具，不隶属于中国国家铁路集团、12306
              或任何铁路运营方，也不提供售票、代购、余票、实时票价或晚点服务。
            </p>
          </section>

          <section className="notice-section">
            <h3>数据与时效</h3>
            <p>
              当前数据快照为 <strong>{feedVersion}</strong>。本工具不提供实时信息；线路、车站、车次与时刻均用于图定计划的可视化和方案比较，
              可能因调图、临时停开、站位调整等原因与实际开行不同。实际车次、时刻、票价与乘车安排请以
              <a href={OFFICIAL_URL} target="_blank" rel="noreferrer"> 12306 </a>
              和车站公告为准。
            </p>
          </section>

          <section className="notice-section">
            <h3>行程与定位</h3>
            <ul>
              <li>行程结果基于图定时刻表与开行日历计算；同城异站换乘的换站时间是按距离估算，不含实时交通、步行排队等情况。</li>
              <li>「附近车站」显示的是按图定时刻估算的下一班车，不是实时到站信息。</li>
              <li>开发者模式中的在途视图也是图定推演，不是列车实时定位。</li>
            </ul>
          </section>

          <section className="notice-section">
            <h3>数据来源与修改</h3>
            <ul className="notice-sources">
              {attribution.map((line) => <li key={line}>{line}</li>)}
            </ul>
            <p>
              时刻与车站数据来自 <a href={GTFS_URL} target="_blank" rel="noreferrer">wensimehrp/chinese-railway-gtfs</a>，
              按 <a href={CC_BY_URL} target="_blank" rel="noreferrer">CC BY 4.0</a> 使用；车站坐标涉及
              <a href={OSM_URL} target="_blank" rel="noreferrer"> OpenStreetMap 贡献者（ODbL）</a>；底图由
              <a href={OPENFREEMAP_URL} target="_blank" rel="noreferrer"> OpenFreeMap </a>
              等服务提供。本项目对数据进行了合并、修正、简化、分片、缺失径路估算等处理，原始数据权利仍归相应权利人。
            </p>
          </section>

          <section className="notice-section">
            <h3>隐私与本地数据</h3>
            <ul>
              <li>无需登录；应用本身不包含广告、用户画像或追踪 SDK。</li>
              <li>定位由浏览器在你的设备上本地计算，应用不会上传精确坐标。</li>
              <li>图钉、备注与 GeoJSON 图层保存在浏览器 localStorage 中；你可随时导出或通过清除站点数据删除。</li>
              <li>加载底图瓦片、字体等第三方资源时，相关服务可能接收 IP 地址、浏览器信息等网络日志，适用其各自的隐私政策。</li>
              <li>分享链接包含地图视野、筛选条件、站点或行程查询参数，不包含你的精确位置或自定义标记；请自行判断行程信息是否适合分享。</li>
            </ul>
          </section>

          <p className="notice-foot">继续使用本工具即表示你已了解上述使用边界。本说明不构成任何票务承诺或官方出行建议。</p>
        </div>

        <footer className="notice-actions">
          <button className="primary-btn" onClick={onClose}>我知道了</button>
        </footer>
      </section>
    </div>
  );
}
