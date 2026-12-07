import { useEffect, useState } from 'react';
import { doc, onSnapshot } from 'firebase/firestore';
import { db, firebaseSetupError } from './firebase';
import BusBoard from './BusBoard';
import CloudColorEditor from './CloudColorEditor';
import CloudRouteOrder from './CloudRouteOrder';
import CloudRouteDelete from './CloudRouteDelete';




function validateBoard(data) {
  if (!data || data.schemaVersion !== 1) {
    return '雲端資料版本不符合預期，暫停顯示。';
  }

  if (!Array.isArray(data.routes)) {
    return '雲端路線資料格式不正確，暫停顯示。';
  }

  if (
    !data.groupColors ||
    typeof data.groupColors !== 'object' ||
    Array.isArray(data.groupColors)
  ) {
    return '雲端分組顏色資料格式不正確，暫停顯示。';
  }

  const ids = new Set();

  for (const item of data.routes) {
    const valid =
      item &&
      typeof item === 'object' &&
      typeof item.id === 'string' &&
      item.id.length > 0 &&
      typeof item.group === 'string' &&
      typeof item.route === 'string' &&
      typeof item.bound === 'string' &&
      typeof item.stopId === 'string' &&
      (
        item.company === 'CTB' ||
        (
          (item.company === undefined || item.company === 'KMB') &&
          typeof item.serviceType === 'string'
        )
      );

    if (!valid || ids.has(item.id)) {
      return '雲端路線資料有缺漏或重複識別碼，暫停顯示。';
    }

    ids.add(item.id);
  }

  return '';
}

export default function CloudBusBoard({ now }) {
  const [retryKey, setRetryKey] = useState(0);
  const [state, setState] = useState({
    status: 'loading',
    message: '正在讀取雲端巴士設定…',
    board: null,
    fromCache: false,
  });

  useEffect(() => {
    if (!db) {
      setState({
        status: 'error',
        message: firebaseSetupError || 'Firebase 尚未初始化。',
        board: null,
        fromCache: false,
      });

      return undefined;
    }

    setState({
      status: 'loading',
      message: '正在讀取雲端巴士設定…',
      board: null,
      fromCache: false,
    });

    const boardRef = doc(db, 'boards', 'main');

    const unsubscribe = onSnapshot(
      boardRef,
      { includeMetadataChanges: true },
      (snapshot) => {
        // 快取中沒有文件，不代表伺服器上也沒有。
        if (!snapshot.exists()) {
          if (snapshot.metadata.fromCache) {
            setState({
              status: 'loading',
              message: '本機快取沒有顯示板，正在等待伺服器回應…',
              board: null,
              fromCache: true,
            });
          } else {
            setState({
              status: 'error',
              message:
                '伺服器回覆：boards/main 不存在。沒有使用本機資料覆蓋雲端。',
              board: null,
              fromCache: false,
            });
          }

          return;
        }

        const data = snapshot.data();
        const validationError = validateBoard(data);

        if (validationError) {
          setState({
            status: 'error',
            message: validationError,
            board: null,
            fromCache: snapshot.metadata.fromCache,
          });

          return;
        }

        setState({
          status: 'ready',
          message: '',
          board: {
            // 舊路線沒有公司欄位時，仍按九巴／龍運處理。
            routes: data.routes.map((item) => ({
              ...item,
              company: item.company === 'CTB' ? 'CTB' : 'KMB',
            })),
            groupColors: data.groupColors,
          },
          fromCache: snapshot.metadata.fromCache,
        });
      },
      (error) => {
        console.error('讀取雲端顯示板失敗：', error);

        setState({
          status: 'error',
          message:
            error?.code === 'permission-denied'
              ? '讀取被拒絕。請檢查 boards/main 的 Firestore 規則。'
              : `未能讀取雲端設定${
                  error?.code ? `（${error.code}）` : ''
                }。請檢查網絡後重試。`,
          board: null,
          fromCache: false,
        });
      }
    );

    return unsubscribe;
  }, [retryKey]);

  if (state.status !== 'ready') {
    return (
      <section className="card bus-board" aria-label="巴士到站時間">
        <h2>🚌 巴士到站時間</h2>

        <p
          className={state.status === 'error' ? 'bus-error' : 'bus-caption'}
          role={state.status === 'error' ? 'alert' : 'status'}
        >
          {state.message}
        </p>

        <p className="bus-caption">
          如果長時間未能載入，請檢查網絡後重試。
          本機設定不會被刪除或自動上傳。
        </p>

        <button
          type="button"
          className="bus-small-button"
          onClick={() => setRetryKey((value) => value + 1)}
        >
          重新讀取
        </button>
      </section>
    );
  }

  return (
    <>
      <p className="cloud-board-status" role="status">
        {state.fromCache
          ? '☁️ 顯示雲端快取；尚未確認是否為最新設定。'
          : '☁️ 巴士設定已從伺服器確認。'}
        {' '}已啟用顏色、排序及路線刪除；新增尚未啟用。      </p>

      <BusBoard now={now} cloudData={state.board} readOnly />
      <CloudColorEditor
  board={state.board}
  fromCache={state.fromCache}
/>
<BusBoard now={now} cloudData={state.board} readOnly />

<CloudColorEditor
  board={state.board}
  fromCache={state.fromCache}
/>

<CloudRouteOrder
  board={state.board}
  fromCache={state.fromCache}
/>
<CloudRouteDelete
  board={state.board}
  fromCache={state.fromCache}
/>


    </>
  );
}
