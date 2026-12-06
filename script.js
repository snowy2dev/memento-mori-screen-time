/*
 * Memento Mori — Screen Time Calculator
 *
 * How the app flows:
 *   1. The user fills in the calculator form            (CalculatorScreen)
 *   2. On submit, inputs are validated one by one;
 *      the first problem is shown inline and focused     (CalculatorScreen.validate)
 *   3. Valid inputs are turned into numbers              (ScreenTimeStats — pure math, no DOM)
 *   4. The numbers are rendered on two results pages
 *      that slide vertically inside the phone screen     (ResultsScreen)
 *   5. Tapping the phone's home bar fades the results
 *      out and returns to an empty calculator            (ScreenTimeApp.returnHome)
 */
"use strict";


/* ==========================================================================
   Configuration
   ========================================================================== */

const SITE_URL = "https://screentime-mori.org/";

const HOURS_PER_DAY = 24;
const DAYS_PER_YEAR = 365.25;
const MS_PER_DAY = 1000 * 60 * 60 * HOURS_PER_DAY;

/** Assumptions behind the numbers (the sleep one is also stated on results page 2). */
const ASSUMPTIONS = Object.freeze({
    averageLifespanYears: 82,
    wakingHoursPerDay: 16,      // i.e. 8 hours of sleep
});

/** Animation timings, in milliseconds. */
const TIMING = Object.freeze({
    countUp: 960,               // main "X days" result counting up
    showResultsDelay: 69,       // pause before swapping the calculator for the results
    hideResults: 300,           // matches the 0.3s opacity transition on #results in styles.css
    fadeInDelay: 10,            // lets the browser apply opacity 0 before fading back to 1
});


/* ==========================================================================
   Small helpers
   ========================================================================== */

const byId = (id) => document.getElementById(id);

/** Resolves after `ms` milliseconds, so animations can be written with `await`. */
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** Moves focus for screen readers / keyboards without scrolling the page. */
const focusWithoutScroll = (element) => element.focus({ preventScroll: true });

/** Rounds and adds thousands separators: formatNumber(12345.67) -> "12,345.7". */
function formatNumber(value, decimals = 1) {
    return Number(value.toFixed(decimals)).toLocaleString();
}

/** Easing curve that starts fast and settles gently. `t` runs from 0 to 1. */
function easeOutCubic(t) {
    return 1 - Math.pow(1 - t, 3);
}

function hoursToYears(hours) {
    return hours / HOURS_PER_DAY / DAYS_PER_YEAR;
}

/**
 * Counts a number up from 0 inside an element over `duration` ms, easing out
 * as it lands, then calls `onComplete`.
 */
function animateCountUp(element, target, { duration, suffix, onComplete }) {
    const startTime = performance.now();

    function step(now) {
        const progress = Math.min((now - startTime) / duration, 1);

        if (progress < 1) {
            const current = target * easeOutCubic(progress);
            element.textContent = Math.floor(current).toLocaleString() + suffix;
            requestAnimationFrame(step);
        } else {
            element.textContent = formatNumber(target) + suffix;    // land on the exact value
            onComplete();
        }
    }

    requestAnimationFrame(step);
}


/* ==========================================================================
   Dates
   ========================================================================== */

/** "YYYY-MM-DD" as a Date at local midnight. */
function localMidnight(isoDate) {
    return new Date(`${isoDate}T00:00:00`);
}

/** Number of full years from `start` to `end`, e.g. someone's age today. */
function wholeYearsBetween(start, end) {
    const years = end.getFullYear() - start.getFullYear();
    const monthDiff = end.getMonth() - start.getMonth();
    const dayDiff = end.getDate() - start.getDate();

    const anniversaryNotReachedYet = monthDiff < 0 || (monthDiff === 0 && dayDiff < 0);
    return anniversaryNotReachedYet ? years - 1 : years;
}

function addYears(date, years) {
    const result = new Date(date);
    result.setFullYear(result.getFullYear() + years);
    return result;
}

/** `month` is 1–12. Day 0 of the next month is the last day of this one. */
function daysInMonth(year, month) {
    return new Date(year, month, 0).getDate();
}

const padTwoDigits = (number) => String(number).padStart(2, "0");

/** Keeps only digits and adds slashes as the user types: "04121999" -> "04/12/1999". */
function formatDateMask(raw) {
    const digits = raw.replace(/\D/g, "");

    if (digits.length <= 2) return digits;
    if (digits.length <= 4) return `${digits.slice(0, 2)}/${digits.slice(2)}`;
    return `${digits.slice(0, 2)}/${digits.slice(2, 4)}/${digits.slice(4, 8)}`;
}

/**
 * Reads the birthdate from whichever input the user filled in. The native
 * date picker wins if both have a value.
 * @returns {{ date: Date } | { error: string }}  date is at local midnight
 */
function parseBirthdate(pickerValue, typedValue, today) {
    const result = pickerValue ? parsePickerDate(pickerValue) : parseTypedDate(typedValue);

    if (result.error) return result;
    if (result.date > today) return { error: "Birthdate cannot be in the future!" };
    return result;
}

/** Native <input type="date"> value, already "YYYY-MM-DD". */
function parsePickerDate(value) {
    const date = localMidnight(value);

    if (Number.isNaN(date.getTime())) return { error: "Please enter a valid birthdate." };
    return { date };
}

/** Text input value: "MM/DD/YYYY". */
function parseTypedDate(value) {
    if (!value) return { error: "Please enter your birthdate." };

    const match = value.match(/^(\d{2})\/(\d{2})\/(\d{4})$/);
    if (!match) return { error: "Use MM/DD/YYYY." };

    const [month, day, year] = match.slice(1).map(Number);

    if (year < 1000) return { error: "Please enter a valid 4-digit year." };
    if (month < 1 || month > 12) return { error: "Month must be between 01 and 12." };
    if (day < 1 || day > daysInMonth(year, month)) return { error: "That day is not valid for that month." };

    const isoDate = `${year}-${padTwoDigits(month)}-${padTwoDigits(day)}`;

    // Make sure the date didn't roll over into another day/month
    const date = localMidnight(isoDate);
    const rolledOver =
        Number.isNaN(date.getTime()) ||
        date.getFullYear() !== year ||
        date.getMonth() + 1 !== month ||
        date.getDate() !== day;
    if (rolledOver) return { error: "Please enter a valid birthdate." };

    return { date };
}


/* ==========================================================================
   ScreenTimeStats — every number the results screens show (pure math)
   ========================================================================== */

class ScreenTimeStats {
    /**
     * @param {object}  inputs
     * @param {number}  inputs.dailyHours       average screen time per day
     * @param {number}  inputs.ageStarted       age they started using screens
     * @param {number}  inputs.age              current age in whole years
     * @param {Date}    inputs.screenStartDate  birthdate + ageStarted years
     * @param {Date}    inputs.today
     */
    constructor({ dailyHours, ageStarted, age, screenStartDate, today }) {
        this.dailyHours = dailyHours;
        this.ageStarted = ageStarted;

        // Screen time so far
        const daysSinceStart = (today - screenStartDate) / MS_PER_DAY;
        this.totalHours = dailyHours * daysSinceStart;
        this.totalDays = this.totalHours / HOURS_PER_DAY;
        this.totalYears = this.totalDays / DAYS_PER_YEAR;

        // Share of waking hours since they started that went to screens
        const wakingHoursSinceStart = ASSUMPTIONS.wakingHoursPerDay * daysSinceStart;
        this.wakingLifePercent = (this.totalHours / wakingHoursSinceStart) * 100;

        // Projection: the same habit from the starting age to average lifespan
        this.habitSpanYears = ASSUMPTIONS.averageLifespanYears - ageStarted;
        this.projectedHours = dailyHours * this.habitSpanYears * DAYS_PER_YEAR;
        this.projectedYears = hoursToYears(this.projectedHours);

        // Years left from today to average lifespan: the only time a cut can still save
        this.yearsRemaining = Math.max(0, ASSUMPTIONS.averageLifespanYears - age);
    }

    /**
     * Time returned over the rest of their life by cutting `hoursPerDay` from
     * the daily habit, starting today. The cut is capped at the current daily usage.
     */
    timeSavedBy(hoursPerDay) {
        const reduction = Math.min(hoursPerDay, this.dailyHours);
        const hours = reduction * this.yearsRemaining * DAYS_PER_YEAR;
        return { reduction, hours, years: hoursToYears(hours) };
    }
}


/* ==========================================================================
   Form fields
   ========================================================================== */

/**
 * An <input> paired with the <p> that shows its validation message.
 * Editing the input clears its error.
 */
class FormField {
    constructor(inputId, errorId) {
        this.input = byId(inputId);
        this.errorElement = byId(errorId);

        this.onInput(() => this.clearError());
    }

    get value() {
        return this.input.value.trim();
    }

    get isEmpty() {
        return this.value === "";
    }

    get numberValue() {
        return Number(this.value);
    }

    /** False when CSS hides the input (display: none) at the current screen width. */
    get isVisible() {
        return this.input.offsetParent !== null;
    }

    onInput(callback) {
        this.input.addEventListener("input", callback);
    }

    showError(message) {
        this.errorElement.textContent = message;
        this.input.setAttribute("aria-invalid", "true");
        focusWithoutScroll(this.input);
    }

    clearError() {
        this.errorElement.textContent = "";
        this.input.removeAttribute("aria-invalid");
    }
}

/**
 * The birthdate has two inputs, and CSS shows only one depending on screen width:
 *   picker — native <input type="date"> (desktop)
 *   typed  — "MM/DD/YYYY" text input with auto-inserted slashes (mobile)
 * Together they act as a single field.
 */
class BirthdateField {
    /**
     * @param {FormField} picker
     * @param {FormField} typed
     */
    constructor(picker, typed) {
        this.picker = picker;
        this.typed = typed;

        this.typed.onInput(() => {
            this.typed.input.value = formatDateMask(this.typed.input.value);
        });

        // Both inputs hold the same value, so editing either clears both errors
        this.picker.onInput(() => this.clearError());
        this.typed.onInput(() => this.clearError());
    }

    /** @returns {{ date: Date } | { error: string }} */
    read(today) {
        return parseBirthdate(this.picker.value, this.typed.value, today);
    }

    showError(message) {
        this.clearError();
        this.inputToFlag().showError(message);
    }

    clearError() {
        this.picker.clearError();
        this.typed.clearError();
    }

    /**
     * The input the user actually filled in. If both are empty, the one that is
     * on screen (focusing a display:none input does nothing).
     */
    inputToFlag() {
        if (this.picker.value) return this.picker;
        if (this.typed.value) return this.typed;
        return this.picker.isVisible ? this.picker : this.typed;
    }
}


/* ==========================================================================
   CalculatorScreen — the form, its validation, and showing/hiding it
   ========================================================================== */

class CalculatorScreen {
    constructor() {
        this.container = byId("screen");
        this.heading = byId("calculatorHeading");
        this.form = byId("timeCalculator");

        this.hours = new FormField("hoursPerDay", "avgHrsError");
        this.birthdate = new BirthdateField(
            new FormField("birthdate", "birthdateError"),
            new FormField("dateField", "dateFieldError"),
        );
        this.ageStarted = new FormField("ageStarted", "ageSelectError");
    }

    /** Runs `handler` on submit instead of reloading the page. */
    onSubmit(handler) {
        this.form.addEventListener("submit", (event) => {
            event.preventDefault();
            handler();
        });
    }

    /**
     * Checks the fields top to bottom, in the order they appear on screen, and
     * stops at the first problem, showing its message and focusing that input.
     * @returns {{ dailyHours: number, ageStarted: number, age: number, screenStartDate: Date } | null}
     *          the parsed inputs, or null if something is invalid
     */
    validate(today) {
        this.clearErrors();

        // 1. Hours per day
        if (this.hours.isEmpty) return this.reject(this.hours, "Hours per day cannot be blank.");

        const dailyHours = this.hours.numberValue;
        if (Number.isNaN(dailyHours) || dailyHours < 0) {
            return this.reject(this.hours, "Please enter a valid number.");
        }
        if (dailyHours > 23.5) {
            return this.reject(this.hours, "You don't need anymore screen time💀, go to sleep.");
        }
        if (dailyHours > 20) {
            return this.reject(this.hours, "Please enter a valid number, or get some rest if this is really your screentime.");
        }

        // 2. Birthdate
        const birthdate = this.birthdate.read(today);
        if (birthdate.error) return this.reject(this.birthdate, birthdate.error);

        const birthDate = birthdate.date;
        const age = wholeYearsBetween(birthDate, today);

        // 3. Age started
        if (this.ageStarted.isEmpty) return this.reject(this.ageStarted, "Please enter age you started screentime.");

        const ageStarted = this.ageStarted.numberValue;
        if (Number.isNaN(ageStarted) || ageStarted < 0) {
            return this.reject(this.ageStarted, "Please enter a valid number.");
        }
        if (ageStarted > age) {
            return this.reject(this.ageStarted, "Age started must be between 0 and your current age.");
        }

        const screenStartDate = addYears(birthDate, ageStarted);
        if (screenStartDate > today) {
            return this.reject(this.ageStarted, "Screen-time start date cannot be in the future. " +
                "But while you're there, give me Monday's winning lottery numbers");
        }

        return { dailyHours, ageStarted, age, screenStartDate };
    }

    /** Shows `message` on `field`, then returns null to signal "invalid". */
    reject(field, message) {
        field.showError(message);
        return null;
    }

    clearErrors() {
        this.hours.clearError();
        this.birthdate.clearError();
        this.ageStarted.clearError();
    }

    reset() {
        this.form.reset();
        this.clearErrors();
    }

    hide() {
        this.container.style.display = "none";
    }

    async show() {
        this.container.style.display = "block";
        focusWithoutScroll(this.heading);

        // Fade in: start transparent, then let the CSS transition run to opaque
        this.container.style.opacity = "0";
        await wait(TIMING.fadeInDelay);
        this.container.style.opacity = "1";
    }
}


/* ==========================================================================
   Results components
   ========================================================================== */

/** Results page 2: the "Reduce by N hours per day" slider and the time it would save. */
class TimeSavedSlider {
    constructor() {
        this.slider = byId("hoursSavedSlider");
        this.label = byId("sliderValue");
        this.hoursOutput = byId("savedHoursResult");
        this.yearsOutput = byId("savedYearsResult");
        this.stats = null;

        this.slider.addEventListener("input", () => this.render());
    }

    /** Use a new set of results and reset the slider to 1 hour (or less). */
    setStats(stats) {
        this.stats = stats;
        this.slider.max = stats.dailyHours;     // can't cut more than they use
        this.slider.value = Math.min(1, stats.dailyHours);
        this.render();
    }

    render() {
        if (!this.stats) return;

        const { reduction, hours, years } = this.stats.timeSavedBy(Number(this.slider.value));

        this.label.textContent = reduction === 1 ? "1 hour per day" : `${reduction} hours per day`;
        this.hoursOutput.textContent = `${formatNumber(hours)} lifetime hours saved`;
        this.yearsOutput.textContent = `${formatNumber(years)} lifetime years returned`;
    }
}

/** Results page 1: "Copy Result" and "Share" buttons plus their status message. */
class ShareControls {
    constructor() {
        this.copyButton = byId("copyResult");
        this.shareButton = byId("shareResult");
        this.status = byId("shareStatus");
        this.text = "";

        // Hide the Share button in browsers without the Web Share API
        if (!navigator.share) this.shareButton.style.display = "none";

        this.copyButton.addEventListener("click", () => this.copy());
        this.shareButton.addEventListener("click", () => this.share());
    }

    setText(text) {
        this.text = text;
    }

    clearStatus() {
        this.status.textContent = "";
    }

    async copy() {
        try {
            await navigator.clipboard.writeText(this.text);
            this.status.textContent = "Copied.";
        } catch {
            this.status.textContent = "Copy failed.";
        }
    }

    async share() {
        if (!navigator.share) {
            this.status.textContent = "Sharing isn't supported here.";
            return;
        }

        try {
            await navigator.share({ text: this.text, url: SITE_URL });
        } catch {
            // The user closed the share sheet; nothing to report
        }
        this.clearStatus();
    }
}


/* ==========================================================================
   ResultsScreen — two stacked pages that slide vertically
     Page 1: total days (animated), hours, years, lifetime projection, sharing
     Page 2: % of waking life, starting age, time-saved slider
   ========================================================================== */

class ResultsScreen {
    constructor() {
        this.container = byId("results");
        this.scroller = byId("resultsScroller");
        this.homeHint = byId("homeHint");

        // `offset` is how far the scroller moves to bring the page into view
        this.page1 = { element: byId("resultsPage1"), heading: byId("resultsHeading"), offset: "0" };
        this.page2 = { element: byId("resultsPage2"), heading: byId("page2Heading"), offset: "-50%" };
        this.hasSeenPage2 = false;
        this.stats = null;

        this.output = {
            totalDays: byId("mainResult"),
            totalHours: byId("totalHours"),
            totalYears: byId("totalYears"),
            projection: byId("lifetimeProjection"),
            wakingPercent: byId("timePercentage"),
            startAge: byId("page2ScreenStartAge"),
        };
        this.timeSaved = new TimeSavedSlider();
        this.share = new ShareControls();

        // Page 2 is never hidden, only translated off-screen, so keep it out of
        // the tab order until it is actually showing
        this.page2.element.inert = true;

        byId("next").addEventListener("click", () => {
            this.hasSeenPage2 = true;
            this.renderPage2();
            this.goToPage(this.page2);
        });
        byId("back").addEventListener("click", () => this.goToPage(this.page1));
    }

    /** Stores a new set of results and resets the slider to match them. */
    load(stats) {
        this.stats = stats;
        this.timeSaved.setStats(stats);
    }

    /** Fills in page 1 from the loaded results. Page 2 is filled in when "Next" is clicked. */
    renderPage1() {
        const stats = this.stats;

        animateCountUp(this.output.totalDays, stats.totalDays, {
            duration: TIMING.countUp,
            suffix: " days",
            // Once the count-up lands, the slider is reset to the latest results again
            onComplete: () => this.timeSaved.setStats(this.stats),
        });

        this.output.totalHours.textContent = `${formatNumber(stats.totalHours)} total hours`;
        this.output.totalYears.textContent = `${formatNumber(stats.totalYears)} total years`;
        this.output.projection.textContent =
            `If you continue this daily habit, you will spend ${formatNumber(stats.projectedHours)} hours ` +
            `or ${formatNumber(stats.projectedYears)} years staring at a screen in your lifetime.`;
        this.share.setText(
            `I've spent ${formatNumber(stats.totalDays)} total days on screens. Check your time: ${SITE_URL}`);
    }

    renderPage2() {
        const percent = Number(this.stats.wakingLifePercent.toFixed(0));
        this.output.wakingPercent.textContent = `${percent}% of your waking life`;
        this.output.startAge.textContent = `on screens since age ${this.stats.ageStarted}`;
    }

    /** Slides `page` into view, moves focus to it, and makes the other page inert. */
    goToPage(page) {
        const otherPage = page === this.page1 ? this.page2 : this.page1;

        page.element.inert = false;
        this.scroller.style.transform = `translateY(${page.offset})`;
        focusWithoutScroll(page.heading);
        otherPage.element.inert = true;
    }

    /** Jumps back to page 1 without moving focus, for when the screen is hidden. */
    resetToPage1() {
        this.scroller.style.transform = `translateY(${this.page1.offset})`;
        this.page1.element.inert = false;
        this.page2.element.inert = true;
    }

    show() {
        this.container.style.display = "block";
        focusWithoutScroll(this.page1.heading);
        this.container.style.opacity = "1";
    }

    /** Slides down and fades out, then takes the screen out of the layout. */
    async hide() {
        // The "tap the home bar" hint lives on page 2. Once they've seen it, stop showing it.
        if (this.hasSeenPage2) this.homeHint.style.display = "none";
        this.resetToPage1();
        this.share.clearStatus();

        this.container.style.transform = "translateY(40px)";
        this.container.style.opacity = "0";
        await wait(TIMING.hideResults);

        this.container.style.display = "none";
        this.container.style.transform = "translateY(0)";
    }
}


/* ==========================================================================
   ScreenTimeApp — connects the two screens and the phone's home bar
   ========================================================================== */

class ScreenTimeApp {
    constructor() {
        this.calculator = new CalculatorScreen();
        this.results = new ResultsScreen();

        this.calculator.onSubmit(() => this.calculate());
        byId("homeBar").addEventListener("click", () => this.returnHome());
    }

    calculate() {
        const today = new Date();
        const inputs = this.calculator.validate(today);
        if (!inputs) return;

        this.results.load(new ScreenTimeStats({ ...inputs, today }));
        this.results.renderPage1();
        this.showResults();
    }

    async showResults() {
        this.results.resetToPage1();
        await wait(TIMING.showResultsDelay);
        this.calculator.hide();
        this.results.show();
    }

    /** Home bar: dismiss the results and start over with an empty form. */
    async returnHome() {
        this.calculator.reset();
        await this.results.hide();
        await this.calculator.show();
    }
}


// script.js is loaded at the end of <body>, so the DOM is already available
new ScreenTimeApp();
