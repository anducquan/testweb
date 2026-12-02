(function () {
  const queueKey = 'pendingCloudSyncOperationsV1';

  window.syncToCloud = function (key, data, changes) {
    if (!Array.isArray(changes) || changes.length === 0) {
      console.error(`Thiếu danh sách thay đổi đồng bộ cho "${key}".`);
      return;
    }

    try {
      const queue = JSON.parse(localStorage.getItem(queueKey)) || [];
      queue.push({
        key,
        changes: changes.map(change => {
          const id = String(change && change.id || '');
          return {
            id,
            deleted: Boolean(change && change.deleted),
            value: change && change.deleted ? undefined : data && data[id]
          };
        })
      });
      localStorage.setItem(queueKey, JSON.stringify(queue));
    } catch (error) {
      console.error('Không lưu được thay đổi chờ đồng bộ:', error);
    }
  };

  window.takePendingSyncOperations = function () {
    try {
      const queue = JSON.parse(localStorage.getItem(queueKey)) || [];
      localStorage.removeItem(queueKey);
      return Array.isArray(queue) ? queue : [];
    } catch (error) {
      console.error('Không đọc được thay đổi chờ đồng bộ:', error);
      return [];
    }
  };
})();
