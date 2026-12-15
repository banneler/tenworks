/** Where login lands. Phones go to Shop Floor; iPad and desktop stay on Command Center. */

export function getPostLoginPath({
    search = '',
    userAgent = '',
    standalone = false,
    displayModeStandalone = false,
    narrow = false,
} = {}) {
    const params = new URLSearchParams(String(search || '').replace(/^\?/, ''));
    if (params.get('desktop') === '1') return 'command-center.html';
    const forceMobile = params.get('app') === 'mobile';
    const mobileUa = /Android.+Mobile|iPhone|iPod|Windows Phone/i.test(userAgent || '');
    if (standalone || displayModeStandalone || forceMobile || mobileUa || narrow) return 'mobile.html';
    return 'command-center.html';
}
