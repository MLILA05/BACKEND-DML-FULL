/**
 * Owner-only interactive pairing workflow.
 * No pairing codes are returned from this function or accessible via HTTP.
 * Driver is dependency-injected so the workflow can be tested without WhatsApp.
 */
export function bounded(promise, milliseconds, signal) {
  return new Promise((resolve, reject) => {
    if (signal?.aborted) { Promise.resolve(promise).catch(() => {}); return reject(signal.reason || new Error('Cancelled')); }
    const timeout = setTimeout(() => finish(reject, new Error('Operation timed out')), milliseconds);
    const abort = () => finish(reject, signal.reason || new Error('Cancelled'));
    function finish(fn, value) {
      clearTimeout(timeout);
      signal?.removeEventListener('abort', abort);
      fn(value);
    }
    signal?.addEventListener('abort', abort, { once: true });
    Promise.resolve(promise).then(v => finish(resolve, v), e => finish(reject, e));
  });
}

export async function updateOwnProfile({ driver, phone, photo, signal, onPhase, displayCode, pairTimeout = 270000 }) {
  let socket, generation = 0, restarts = 0, closing = false;
  let applied = false, unlinkRequested = false, linked = false;
  let failure = null;
  let resolveReady, rejectReady;
  const ready = new Promise((resolve, reject) => {
    resolveReady = resolve; rejectReady = reject;
  });

  function openSocket() {
    if (closing || signal?.aborted) { rejectReady(new Error('Cancelled')); return; }
    const epoch = ++generation;
    try {
      // This driver attaches connection-update listeners before asynchronous events arrive.
      socket = driver.open(update => {
        if (closing || epoch !== generation) return;
        if (update.connection === 'open') {
          linked = true;
          resolveReady(socket);
        } else if (update.connection === 'close') {
          const code = update.lastDisconnect?.error?.output?.statusCode;
          if (code === 515 && driver.hasIdentity() && restarts < 2 && !linked) {
            restarts++;
            onPhase('reconnecting');
            openSocket();
          } else {
            rejectReady(new Error('Connection closed before authorization'));
          }
        }
      });
      if (!driver.hasIdentity()) {
        const activeSocket = socket;
        Promise.resolve().then(() => driver.requestCode(activeSocket, phone)).then(code => {
          if (closing || epoch !== generation || linked || signal?.aborted) return;
          if (typeof code !== 'string' || !/^[A-Z0-9]{8}$/i.test(code)) {
            rejectReady(new Error('Unexpected pairing response')); return;
          }
          // Deliberately visible only to the local terminal operator.
          displayCode(code);
          onPhase('waiting_for_phone');
        }).catch(error => { if (!closing && epoch === generation) rejectReady(error); });
      }
    } catch (error) {
      rejectReady(error);
    }
  }
  try {
    onPhase('connecting');
    openSocket();
    const authorizedSocket = await bounded(ready, pairTimeout, signal);
    if (signal?.aborted) throw signal.reason || new Error('Cancelled');
    if (!driver.isOwner(authorizedSocket, phone)) throw new Error('Linked account does not match the configured owner');
    onPhase('updating');
    await bounded(driver.updatePhoto(authorizedSocket, photo), 40000, signal);
    applied = true;
  } catch (error) {
    failure = error;
  } finally {
    closing = true;
    ++generation;
    if (socket && (linked || driver.hasIdentity())) {
      onPhase('unlinking');
      // Baileys logout requests removal of the companion; it is not an acknowledged
      // server-side proof of unlinking. Always instruct the owner to verify.
      try {
        await bounded(driver.logout(socket), 12000);
        unlinkRequested = true;
      } catch { /* Owner must manually remove the temporary device if present. */ }
    }
    if (socket) {
      try { await bounded(driver.close(socket), 3000); } catch {}
    }
    try { driver.release(); } catch {}
    photo.fill(0);
  }
  return {
    updateCompleted: applied,
    unlinkRequested,
    // If a handshake is interrupted, device registration may have happened
    // before the client received credentials. Verification is always required.
    verifyLinkedDevices: true,
    phase: applied
      ? (unlinkRequested ? 'complete' : 'manual_unlink_required')
      : (signal?.aborted ? 'cancelled' : 'failed'),
    failure: failure ? 'The pairing or profile update did not complete.' : null
  };
}
