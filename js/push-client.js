function urlBase64ToUint8Array(base64String) {
    const padding = '='.repeat((4 - (base64String.length % 4)) % 4);
    const base64 = (base64String + padding).replace(/-/g, '+').replace(/_/g, '/');
    const raw = atob(base64);
    const output = new Uint8Array(raw.length);
    for (let i = 0; i < raw.length; i += 1) output[i] = raw.charCodeAt(i);
    return output;
}

export async function ensurePushSubscription(supabase, userId) {
    try {
        if (!userId || typeof navigator === 'undefined') return { skipped: true };
        if (!('serviceWorker' in navigator) || !('PushManager' in window) || typeof Notification === 'undefined') {
            return { skipped: true };
        }
        const infoRes = await fetch('/api/push');
        if (!infoRes.ok) return { skipped: true };
        const info = await infoRes.json();
        if (!info.enabled || !info.publicKey) return { skipped: true };
        const permission = Notification.permission === 'granted'
            ? 'granted'
            : await Notification.requestPermission();
        if (permission !== 'granted') return { skipped: true };
        const reg = await navigator.serviceWorker.ready;
        let sub = await reg.pushManager.getSubscription();
        if (!sub) {
            sub = await reg.pushManager.subscribe({
                userVisibleOnly: true,
                applicationServerKey: urlBase64ToUint8Array(info.publicKey),
            });
        }
        const json = sub.toJSON();
        const { error } = await supabase.from('push_subscriptions').upsert({
            user_id: userId,
            endpoint: json.endpoint,
            p256dh: json.keys?.p256dh,
            auth: json.keys?.auth,
        }, { onConflict: 'user_id,endpoint' });
        if (error) return { skipped: true };
        return { ok: true };
    } catch {
        return { skipped: true };
    }
}

export async function notifyTimeRequest(accessToken, payload) {
    if (!accessToken) return { skipped: true };
    try {
        const res = await fetch('/api/push', {
            method: 'POST',
            headers: {
                'Content-Type': 'application/json',
                Authorization: `Bearer ${accessToken}`,
            },
            body: JSON.stringify({ action: 'notify', ...payload }),
        });
        if (!res.ok) return { skipped: true };
        return await res.json();
    } catch {
        return { skipped: true };
    }
}
