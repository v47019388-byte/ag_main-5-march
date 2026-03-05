/**
 * Weekly Calendar Custom Element
 * File: custom-element/weeklyCalendar.js
 * 
 * Architecture: 3-table model
 *   Receives pre-merged session data from calendarPage.js.
 *   Each session object has: sessionId, name, category, capacity,
 *   facilitator, room, color, bookedSeats, startDateTime, endDateTime.
 *   Colors are already resolved programmatically from category.
 *   No hardcoded color map needed.
 * 
 * In Wix Studio:
 * 1. Add a Custom Element to your page
 * 2. Choose "Velo File" as the source
 * 3. Create this file and select it
 * 4. Set the Tag Name to: weekly-calendar
 */

class WeeklyCalendar extends HTMLElement {
  constructor() {
    super();

    this.sessions = [];
    this.userBookings = {};  // { sessionId: { status, waitlistPosition } }
    this.weekStart = this.getWeekStart(new Date());

    this.attachShadow({ mode: 'open' });
  }

  connectedCallback() {
    this.render();
  }

  static get observedAttributes() {
    return ['sessions', 'weekstart', 'user-bookings'];
  }

  attributeChangedCallback(name, oldValue, newValue) {
    if (!newValue) return;
    try {
      if (name === 'sessions') {
        this.sessions = JSON.parse(newValue);
        this.render();
      }
      if (name === 'weekstart') {
        this.weekStart = new Date(newValue);
        this.render();
      }
      if (name === 'user-bookings') {
        // Expected: { "sessionId1": { status: "confirmed" }, "sessionId2": { status: "waitlisted", waitlistPosition: 3 } }
        this.userBookings = JSON.parse(newValue);
        this.render();
      }
    } catch (e) {
      console.error(`[WeeklyCalendar] Error parsing ${name}:`, e);
    }
  }

  getWeekStart(date) {
    const d = new Date(date);
    d.setDate(d.getDate() - d.getDay());
    d.setHours(0, 0, 0, 0);
    return d;
  }

  getSessionsForDay(dayIndex) {
    const dayStart = new Date(this.weekStart);
    dayStart.setDate(dayStart.getDate() + dayIndex);
    dayStart.setHours(0, 0, 0, 0);

    const dayEnd = new Date(dayStart);
    dayEnd.setDate(dayEnd.getDate() + 1);

    return this.sessions.filter(s => {
      if (!s.startDateTime) return false;
      const d = new Date(s.startDateTime);
      return d >= dayStart && d < dayEnd;
    }).sort((a, b) => new Date(a.startDateTime) - new Date(b.startDateTime));
  }

  formatTime(dt) {
    if (!dt) return '';
    return new Date(dt).toLocaleTimeString('en-US', { hour: 'numeric', minute: '2-digit', hour12: true });
  }

  isToday(dayIndex) {
    const day = new Date(this.weekStart);
    day.setDate(day.getDate() + dayIndex);
    const today = new Date();
    return day.toDateString() === today.toDateString();
  }

  getDayName(i) {
    return ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'][i];
  }

  getFullDayName(i) {
    return ['Sunday', 'Monday', 'Tuesday', 'Wednesday', 'Thursday', 'Friday', 'Saturday'][i];
  }

  // ── Unique categories for legend ──
  getUniqueCategories() {
    const seen = new Map();
    for (const s of this.sessions) {
      if (s.category && !seen.has(s.category)) {
        seen.set(s.category, s.color || '#9E9E9E');
      }
    }
    return seen;
  }

  // ── Event Dispatchers ──

  handleTitleClick(sessionId) {
    this.dispatchEvent(new CustomEvent('session-click', {
      detail: { sessionId },
      bubbles: true,
      composed: true
    }));
  }

  handleBookClick(sessionId) {
    this.dispatchEvent(new CustomEvent('book-click', {
      detail: { sessionId },
      bubbles: true,
      composed: true
    }));
  }

  handleWaitlistClick(sessionId) {
    this.dispatchEvent(new CustomEvent('waitlist-click', {
      detail: { sessionId },
      bubbles: true,
      composed: true
    }));
  }

  // ── Render ──

  render() {
    const days = [];
    for (let i = 0; i < 7; i++) {
      const dayDate = new Date(this.weekStart.getTime() + i * 86400000);
      days.push({
        index: i,
        name: this.getDayName(i),
        fullName: this.getFullDayName(i),
        date: dayDate.getDate(),
        month: dayDate.toLocaleString('en-US', { month: 'short' }),
        isToday: this.isToday(i),
        sessions: this.getSessionsForDay(i)
      });
    }

    const categories = this.getUniqueCategories();

    this.shadowRoot.innerHTML = `
      <style>
        :host {
          display: block;
          font-family: 'Segoe UI', 'Helvetica Neue', Arial, sans-serif;
          --primary: #2196F3;
          --primary-dark: #1565C0;
          --text: #333;
          --text-light: #666;
          --bg: #f8f9fa;
          --border: #e0e0e0;
          --card-shadow: 0 1px 3px rgba(0,0,0,0.1);
          --radius: 8px;
        }

        * { box-sizing: border-box; margin: 0; padding: 0; }

        .calendar {
          width: 100%;
          background: white;
          border-radius: var(--radius);
          overflow: hidden;
          box-shadow: 0 2px 12px rgba(0,0,0,0.08);
        }

        /* ── Header ── */
        .header {
          display: grid;
          grid-template-columns: repeat(7, 1fr);
          background: linear-gradient(135deg, var(--primary), var(--primary-dark));
          color: white;
        }

        .day-header {
          padding: 14px 6px;
          text-align: center;
          border-right: 1px solid rgba(255,255,255,0.15);
        }
        .day-header:last-child { border-right: none; }
        .day-header.today { background: rgba(255,255,255,0.15); }

        .day-name { font-weight: 600; font-size: 13px; margin-bottom: 2px; }
        .day-date { font-size: 22px; font-weight: 300; }

        /* ── Body ── */
        .body {
          display: grid;
          grid-template-columns: repeat(7, 1fr);
          min-height: 350px;
        }

        .day-col {
          border-right: 1px solid var(--border);
          background: var(--bg);
          padding: 6px;
          min-height: 200px;
        }
        .day-col:last-child { border-right: none; }
        .day-col.today { background: #fffde7; }

        .empty-day {
          text-align: center;
          padding: 24px 4px;
          color: #bbb;
          font-size: 12px;
        }

        /* ── Session Card ── */
        .card {
          background: white;
          border-radius: 6px;
          padding: 10px;
          margin-bottom: 8px;
          border-left: 4px solid var(--primary);
          box-shadow: var(--card-shadow);
          transition: transform 0.15s, box-shadow 0.15s;
        }
        .card:hover {
          transform: translateY(-1px);
          box-shadow: 0 3px 8px rgba(0,0,0,0.12);
        }

        .card-title {
          font-weight: 600;
          font-size: 13px;
          color: var(--text);
          cursor: pointer;
          text-decoration: none;
          display: block;
          margin-bottom: 4px;
          line-height: 1.3;
        }
        .card-title:hover { color: var(--primary); }

        .card-time {
          font-size: 11px;
          color: var(--text-light);
          margin-bottom: 3px;
        }

        .card-facilitator {
          font-size: 11px;
          color: var(--text-light);
          margin-bottom: 4px;
        }

        .card-seats {
          font-size: 11px;
          font-weight: 500;
          margin-bottom: 6px;
        }
        .card-seats.available { color: #4caf50; }
        .card-seats.low { color: #ff9800; }
        .card-seats.full { color: #f44336; }

        /* ── Buttons ── */
        .btn {
          display: block;
          width: 100%;
          padding: 7px;
          border: none;
          border-radius: 4px;
          font-size: 11px;
          font-weight: 600;
          cursor: pointer;
          transition: opacity 0.15s;
          text-align: center;
        }
        .btn:hover { opacity: 0.9; }

        .btn-book { background: var(--primary); color: white; }
        .btn-waitlist { background: #ff9800; color: white; }
        .btn-booked { background: #4caf50; color: white; cursor: default; }
        .btn-on-waitlist { background: #9e9e9e; color: white; cursor: default; }
        .btn-full { background: #eee; color: #999; cursor: not-allowed; }

        /* ── Legend ── */
        .legend {
          display: flex;
          justify-content: center;
          gap: 14px;
          padding: 10px;
          background: var(--bg);
          border-top: 1px solid var(--border);
          flex-wrap: wrap;
        }
        .legend-item {
          display: flex;
          align-items: center;
          gap: 5px;
          font-size: 11px;
          color: var(--text-light);
        }
        .legend-dot {
          width: 10px;
          height: 10px;
          border-radius: 3px;
        }

        /* ── Mobile Responsive ── */
        @media (max-width: 768px) {
          .header, .body {
            grid-template-columns: 1fr;
          }
          .day-header {
            border-right: none;
            border-bottom: 1px solid rgba(255,255,255,0.15);
            padding: 10px;
            display: flex;
            align-items: center;
            gap: 10px;
          }
          .day-header .day-name { margin-bottom: 0; }
          .day-header .day-date { font-size: 18px; }

          .day-col {
            border-right: none;
            border-bottom: 1px solid var(--border);
            min-height: auto;
            padding: 8px;
          }
          .day-col .empty-day { padding: 12px; }

          .day-col::before {
            content: attr(data-label);
            display: block;
            font-weight: 600;
            font-size: 13px;
            color: var(--text);
            margin-bottom: 6px;
            padding-bottom: 4px;
            border-bottom: 1px solid var(--border);
          }

          .header { display: none; }
        }
      </style>

      <div class="calendar">
        <div class="header">
          ${days.map(d => `
            <div class="day-header ${d.isToday ? 'today' : ''}">
              <div class="day-name">${d.name}</div>
              <div class="day-date">${d.date}</div>
            </div>
          `).join('')}
        </div>

        <div class="body">
          ${days.map(d => `
            <div class="day-col ${d.isToday ? 'today' : ''}" data-day="${d.index}" data-label="${d.fullName}, ${d.month} ${d.date}">
              ${d.sessions.length > 0
        ? d.sessions.map(s => this.renderCard(s)).join('')
        : '<div class="empty-day">No sessions</div>'}
            </div>
          `).join('')}
        </div>

        <div class="legend">
          ${Array.from(categories.entries()).map(([cat, color]) => `
            <div class="legend-item">
              <div class="legend-dot" style="background:${color}"></div>
              <span>${cat.charAt(0).toUpperCase() + cat.slice(1)}</span>
            </div>
          `).join('')}
        </div>
      </div>
    `;

    this.addListeners();
  }

  renderCard(session) {
    // Color is pre-resolved by calendarPage.js from category
    const color = session.color || '#9E9E9E';
    const booked = session.bookedSeats || 0;
    const total = session.capacity || 20;
    const available = total - booked;
    const isFull = available <= 0;

    // Check user's booking status for this session
    const userStatus = this.userBookings[session.sessionId || session._id];
    const isBooked = userStatus?.status === 'confirmed';
    const isWaitlisted = userStatus?.status === 'waitlisted';
    const waitlistPos = userStatus?.waitlistPosition;

    const id = session.sessionId || session._id;

    // Seat status class
    let seatClass = 'available';
    let seatText = `${available}/${total} seats left`;
    if (isFull) {
      seatClass = 'full';
      seatText = 'Fully booked';
    } else if (available <= 3) {
      seatClass = 'low';
      seatText = `Only ${available} seat${available !== 1 ? 's' : ''} left!`;
    }

    // Button
    let btnHtml;
    if (isBooked) {
      btnHtml = `<div class="btn btn-booked">✓ Booked</div>`;
    } else if (isWaitlisted) {
      btnHtml = `<div class="btn btn-on-waitlist">On Waitlist (#${waitlistPos})</div>`;
    } else if (isFull) {
      btnHtml = `<button class="btn btn-waitlist" data-action="waitlist" data-id="${id}">Join Waitlist</button>`;
    } else {
      btnHtml = `<button class="btn btn-book" data-action="book" data-id="${id}">Book Now</button>`;
    }

    return `
      <div class="card" style="border-left-color:${color}">
        <span class="card-title" data-action="title" data-id="${id}">
          ${session.name || 'Untitled'}
        </span>
        <div class="card-time">${this.formatTime(session.startDateTime)}${session.endDateTime ? ' – ' + this.formatTime(session.endDateTime) : ''}</div>
        ${session.facilitator ? `<div class="card-facilitator">👤 ${session.facilitator}</div>` : ''}
        <div class="card-seats ${seatClass}">${seatText}</div>
        ${btnHtml}
      </div>
    `;
  }

  addListeners() {
    // Title clicks → session-click event
    this.shadowRoot.querySelectorAll('[data-action="title"]').forEach(el => {
      el.addEventListener('click', (e) => {
        e.stopPropagation();
        this.handleTitleClick(el.dataset.id);
      });
    });

    // Book button clicks
    this.shadowRoot.querySelectorAll('[data-action="book"]').forEach(btn => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        this.handleBookClick(btn.dataset.id);
      });
    });

    // Waitlist button clicks
    this.shadowRoot.querySelectorAll('[data-action="waitlist"]').forEach(btn => {
      btn.addEventListener('click', (e) => {
        e.stopPropagation();
        this.handleWaitlistClick(btn.dataset.id);
      });
    });
  }
}

customElements.define('weekly-calendar', WeeklyCalendar);
console.log('[WeeklyCalendar] Custom element registered');
