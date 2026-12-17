---
name: aem-dispatcher-cache
description: Investigate stale or missing pages on the corporate site by checking Dispatcher cache, flush agents and replication queues.
---

# AEM Dispatcher cache issues

1. Check the replication and flush agents on the author instance for blocked queues.
2. Compare the page on each publish instance with the cached copy on the Dispatcher.
3. Look for invalidation rules in the Dispatcher farm that do not match the content path.
4. Recommend a targeted flush rather than clearing the whole cache.
