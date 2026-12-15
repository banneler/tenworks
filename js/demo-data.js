/** Client-only mock inbox and calendar. Dates move with today. No network, no database. */

function mondayOf(date) {
    const d = new Date(date);
    const day = d.getDay();
    const offset = day === 0 ? -6 : 1 - day;
    d.setDate(d.getDate() + offset);
    d.setHours(0, 0, 0, 0);
    return d;
}

function at(monday, dayOffset, hours, minutes) {
    const d = new Date(monday);
    d.setDate(monday.getDate() + dayOffset);
    d.setHours(hours, minutes, 0, 0);
    return d;
}

function stamp(date) {
    return Math.floor(date.getTime() / 1000);
}

export function demoEvents(now = new Date()) {
    const specs = [
        [0, 9, 0, 90, 'Site measure — ZZ Summit Atrium Stair', 'Field measure at the Summit atrium with the GC. Confirm rise, landing, and the existing steel.', 'Summit atrium, Wichita'],
        [0, 15, 0, 30, 'Supplier quote', 'Review the plate and tube quote for the atrium stringers.', 'Ten Works shop'],
        [1, 10, 0, 60, 'Shop drawings review', 'Walk the atrium stair drawings with the detailer before they go back to the architect.', 'Ten Works shop'],
        [2, 13, 30, 45, 'Powder-coat pickup', 'Pick up the bronze rail parts at the coater. Check color against the finish sample.', 'Great Plains Coatings'],
        [3, 11, 0, 60, 'Client walkthrough', 'On-site walkthrough of the lobby screen mockup with the building owner.', 'Downtown lobby'],
        [4, 8, 30, 30, 'GC follow-up', 'Call the superintendent about the install window and site access.', 'Phone'],
        [5, 9, 30, 60, 'Railing fit check', 'Dry-fit the next stair run before powder coat.', 'Ten Works shop'],
        [6, 14, 0, 45, 'Finish sample review', 'Compare the bronze powder sample with the architect’s lobby board.', 'Ten Works shop'],
        [8, 14, 0, 60, 'Install window review', 'Confirm the ZZ Summit Atrium Stair install crew, lift, and street closure.', 'Summit atrium, Wichita'],
        [9, 10, 0, 45, 'Steel delivery', 'Receive the stringer plate. Check heat numbers against the shop drawing.', 'Ten Works yard'],
    ];
    return specs.map(([day, hours, minutes, duration, title, description, location], index) => {
        const start = at(now, day, hours, minutes);
        const end = new Date(start.getTime() + duration * 60 * 1000);
        return {
            id: `demo-ev-${index + 1}`,
            title,
            description,
            location,
            color: 'var(--primary-gold, #d6ad81)',
            startTime: stamp(start),
            endTime: stamp(end),
            calendarId: 'demo',
        };
    });
}

export function demoEventsInRange(startSec, endSec, now = new Date()) {
    const events = demoEvents(now);
    return events.filter((ev) => {
        if (startSec != null && ev.endTime < Number(startSec)) return false;
        if (endSec != null && ev.startTime >= Number(endSec)) return false;
        return true;
    });
}

export function weekStart(which = 'this', now = new Date()) {
    const monday = mondayOf(now);
    if (which === 'next') monday.setDate(monday.getDate() + 7);
    return monday;
}

export function demoThreads(now = new Date()) {
    const rows = [
        ['t1', 0, 9, 40, true, 'Lena Ortiz', 'gc@summitbuilders.example', 'Atrium stair measure Thursday', 'Can your crew be on site at 9 for the ZZ Summit Atrium Stair measure? The lift is booked until noon.', 'Sounds good. We will have the drawings and a tape on site.'],
        ['t2', 0, 8, 15, true, 'Chris Hale', 'chris@greatplainscoat.example', 'Bronze parts ready after lunch', 'The rail package for the lobby screen is off the line. Pickup window is 1:30 today.', 'We will send the shop truck.'],
        ['t3', -1, 16, 5, true, 'Maya Chen', 'maya@northwindarch.example', 'Shop drawings — landing nosing', 'One note on sheet S-4: the landing nosing wants to die into the existing stone, not stop short.', 'We will revise and send a PDF this afternoon.'],
        ['t4', -1, 11, 20, false, 'Jonah Peck', 'quotes@prairieplate.example', 'Stringer plate quote', 'Attached pricing on 1/2 inch plate for the atrium stringers. Lead time is eight shop days.', 'Thanks. We will check it against the takeoff.'],
        ['t5', -2, 15, 45, false, 'Ellen Brooks', 'ellen@summitowners.example', 'Lobby walkthrough', 'Thursday at 11 still works for the screen mockup. I will bring the finish board.', 'We will have the sample hung in the lobby.'],
        ['t6', -2, 9, 10, false, 'Sam Reid', 'sam@summitbuilders.example', 'Measure photos', 'Photos from the existing steel are in the shared folder. The south stringer is out of plumb about 3/8.', 'Noted. We will pick that up on the measure.'],
        ['t7', -3, 13, 0, false, 'Inez Alvarez', 'inez@tenworks.example', 'Weld cell Thursday', 'Cell 2 is clear Thursday afternoon if you want the rail fit check before coat.', 'Put it on the board.'],
        ['t8', -4, 10, 30, false, 'Greg Holtz', 'greg@summitbuilders.example', 'Friday install window', 'Street closure is 6am to 2pm Friday. After that the dock is a tenant move-in.', 'We will be off the dock by 1.'],
        ['t9', 1, 7, 50, false, 'Pat Nguyen', 'pat@prairieplate.example', 'Heat numbers on the delivery', 'Tomorrow’s plate will include the certs. Let me know if the yard gate code changed.', 'Gate code is the same. Thanks Pat.'],
        ['t10', 2, 12, 5, false, 'Maya Chen', 'maya@northwindarch.example', 'Finish sample vs lobby board', 'The bronze sample reads a little red next to the stone. Can you bring the alternate chip next week?', 'We will bring both chips Thursday.'],
    ];
    return rows.map(([id, dayOffset, hours, minutes, unread, fromName, fromEmail, subject, preview, reply]) => {
        const when = at(now, dayOffset, hours, minutes);
        return {
            id,
            unread,
            fromName,
            fromEmail,
            subject,
            preview,
            when: when.toISOString(),
            messages: [
                { fromName, fromEmail, when: when.toISOString(), body: preview },
                {
                    fromName: 'Bryan Anneler',
                    fromEmail: 'bryan@tenworks demo',
                    when: new Date(when.getTime() + 35 * 60 * 1000).toISOString(),
                    body: reply,
                },
            ],
        };
    });
}

export function demoThreadById(id, now = new Date()) {
    return demoThreads(now).find((thread) => thread.id === id) || null;
}

export function formatDemoWhen(iso, now = new Date()) {
    const date = new Date(iso);
    const startToday = new Date(now);
    startToday.setHours(0, 0, 0, 0);
    const startThat = new Date(date);
    startThat.setHours(0, 0, 0, 0);
    const dayDiff = Math.round((startToday - startThat) / 86400000);
    const time = date.toLocaleTimeString(undefined, { hour: 'numeric', minute: '2-digit' });
    if (dayDiff === 0) return time;
    if (dayDiff === 1) return `Yesterday ${time}`;
    if (dayDiff === -1) return `Tomorrow ${time}`;
    return date.toLocaleDateString(undefined, { weekday: 'short', month: 'short', day: 'numeric' });
}
