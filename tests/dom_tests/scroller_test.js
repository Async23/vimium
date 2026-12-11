const createScrollableDiv = (
  fixture,
  { width = 300, height = 200, contentWidth = 300, contentHeight = 1200, style = {} } = {},
) => {
  const element = document.createElement("div");
  Object.assign(element.style, {
    display: "block",
    width: `${width}px`,
    height: `${height}px`,
    overflow: "auto",
    ...style,
  });
  element.innerHTML =
    `<div style="flex:0 0 auto;width:${contentWidth}px;height:${contentHeight}px">Scrollable content</div>`;
  fixture.appendChild(element);
  return element;
};

const dispatchKeyEvent = (type, key, { code = `Key${key.toUpperCase()}`, repeat = false } = {}) => {
  const event = new KeyboardEvent(type, {
    key,
    code,
    repeat,
    bubbles: true,
    cancelable: true,
  });
  handlerStack.bubbleEvent(type, event);
  return event;
};

context("Compositor-first smooth scrolling", () => {
  let fixture;

  setup(() => {
    Mode.reset();
    handlerStack.reset();
    installModes();
    Scroller.reset();
    stub(Settings._settings, "smoothScroll", true);
    stub(globalThis, "windowIsFocused", () => true);
    fixture = document.getElementById("test-div");
    fixture.innerHTML = "";
    document.scrollingElement.scrollTop = 0;
    document.scrollingElement.scrollLeft = 0;
  });

  teardown(() => {
    Scroller.reset();
    fixture.innerHTML = "";
    fixture.removeAttribute("style");
    Mode.reset();
    handlerStack.reset();
    document.scrollingElement.scrollTop = 0;
    document.scrollingElement.scrollLeft = 0;
  });

  should("use native smooth scrollTo on any host when smoothScroll is enabled", () => {
    const scroller = createScrollableDiv(fixture);
    const calls = [];
    stub(scroller, "scrollTo", (arg) => calls.push(arg));
    scroller.dispatchEvent(new Event("DOMActivate", { bubbles: true }));

    Scroller.scrollBy("y", 60, 1, true);
    assert.equal([{ top: 60, behavior: "smooth" }], calls);
  });

  should("use instant performScroll when smoothScroll is disabled", () => {
    stub(Settings._settings, "smoothScroll", false);
    const scroller = createScrollableDiv(fixture);
    const calls = [];
    const origScrollTo = scroller.scrollTo.bind(scroller);
    stub(scroller, "scrollTo", (arg) => {
      calls.push(arg);
      return origScrollTo(arg);
    });
    scroller.dispatchEvent(new Event("DOMActivate", { bubbles: true }));
    Scroller.scrollBy("y", 60, 1, true);
    assert.equal(0, calls.length);
    assert.equal(60, scroller.scrollTop);
  });

  should("accumulate rapid taps and clamp to max scroll using element clientHeight", () => {
    const scroller = createScrollableDiv(fixture, { height: 200, contentHeight: 350 });
    const calls = [];
    stub(scroller, "scrollTo", (arg) => calls.push(arg));
    scroller.dispatchEvent(new Event("DOMActivate", { bubbles: true }));

    Scroller.scrollBy("y", 60, 1, true);
    scroller.scrollTop = 20;
    Scroller.scrollBy("y", 60, 1, true);
    scroller.scrollTop = 55;
    Scroller.scrollBy("y", 60, 1, true);

    assert.equal(
      [
        { top: 60, behavior: "smooth" },
        { top: 120, behavior: "smooth" },
        { top: 150, behavior: "smooth" },
      ],
      calls,
    );
  });

  should("re-anchor to current position when reversing direction mid-scroll", () => {
    const scroller = createScrollableDiv(fixture);
    const calls = [];
    stub(scroller, "scrollTo", (arg) => calls.push(arg));
    scroller.dispatchEvent(new Event("DOMActivate", { bubbles: true }));

    Scroller.scrollBy("y", 200, 1, true);
    scroller.scrollTop = 45;
    Scroller.scrollBy("y", -30, 1, true);

    assert.equal(
      [
        { top: 200, behavior: "smooth" },
        { top: 15, behavior: "smooth" },
      ],
      calls,
    );
  });

  should("preserve orthogonal axis target on rapid axis switch", () => {
    const scroller = createScrollableDiv(fixture, {
      width: 200,
      height: 200,
      contentWidth: 1200,
      contentHeight: 1200,
    });
    const calls = [];
    stub(scroller, "scrollTo", (arg) => calls.push(arg));
    scroller.dispatchEvent(new Event("DOMActivate", { bubbles: true }));

    Scroller.scrollBy("y", 60, 1, true);
    scroller.scrollTop = 3;
    Scroller.scrollBy("x", 60, 1, true);

    assert.equal(
      [
        { top: 60, behavior: "smooth" },
        { left: 60, behavior: "smooth", top: 60 },
      ],
      calls,
    );
  });

  should("clear active target on scrollend and wheel so manual scrolls are not eaten", () => {
    const scroller = createScrollableDiv(fixture);
    const calls = [];
    stub(scroller, "scrollTo", (arg) => calls.push(arg));
    scroller.dispatchEvent(new Event("DOMActivate", { bubbles: true }));

    Scroller.scrollBy("y", 60, 1, true);
    scroller.scrollTop = 60;
    scroller.dispatchEvent(new Event("scrollend"));
    // Manual wheel scrolls back to 30px (inside old 0..60 range)
    scroller.scrollTop = 30;
    Scroller.scrollBy("y", 60, 1, true);
    assert.equal(
      [
        { top: 60, behavior: "smooth" },
        { top: 90, behavior: "smooth" },
      ],
      calls,
    );

    // Mid-flight wheel interrupt cancels in-flight smooth animation and clears active target
    calls.length = 0;
    scroller.scrollTop = 45;
    scroller.dispatchEvent(new WheelEvent("wheel", { deltaY: -15, bubbles: true }));
    Scroller.scrollBy("y", 60, 1, true);
    assert.equal(
      [
        { behavior: "instant", top: 45 },
        { top: 105, behavior: "smooth" },
      ],
      calls,
    );

    // Real bubbling cancelable wheel on the active container applies delta atomically
    const wheelScrollBy = [];
    const origScrollBy = scroller.scrollBy.bind(scroller);
    stub(scroller, "scrollBy", (arg) => {
      wheelScrollBy.push(arg);
      return origScrollBy(arg);
    });
    const wheelEv = new WheelEvent("wheel", { deltaY: -20, bubbles: true, cancelable: true });
    scroller.dispatchEvent(wheelEv);
    assert.isTrue(wheelEv.defaultPrevented);
    assert.equal([{ left: 0, top: -20, behavior: "instant" }], wheelScrollBy);
  });

  should(
    "ignore unrelated, prevented, overscroll-contained, and hidden-axis wheel events during scroll",
    () => {
      const sibling = createScrollableDiv(fixture, { height: 200, contentHeight: 1000 });
      const active = createScrollableDiv(fixture, {
        width: 200,
        height: 200,
        contentWidth: 1000,
        contentHeight: 2000,
        style: { overflowX: "hidden", overflowY: "auto" },
      });
      const contained = createScrollableDiv(active.firstElementChild, {
        width: 150,
        height: 100,
        contentHeight: 500,
        style: { overscrollBehaviorY: "contain" },
      });
      active.scrollTop = 400;
      const calls = [];
      const scrollByCalls = [];
      const origScrollBy = active.scrollBy.bind(active);
      stub(active, "scrollTo", (arg) => calls.push(arg));
      stub(active, "scrollBy", (arg) => {
        scrollByCalls.push(arg);
        return origScrollBy(arg);
      });
      active.dispatchEvent(new Event("DOMActivate", { bubbles: true }));

      Scroller.scrollBy("y", 550, 1, true);
      const probesBefore = scrollByCalls.length;
      active.scrollTop = 430;

      // 1. Sibling wheel does not cancel active animation
      const sibEv = new WheelEvent("wheel", { deltaY: -120, bubbles: true, cancelable: true });
      sibling.dispatchEvent(sibEv);
      assert.isFalse(sibEv.defaultPrevented);

      // 2. Wheel already preventDefault()-ed by page listener does not cancel active animation
      const preventOnce = (e) => e.preventDefault();
      active.addEventListener("wheel", preventOnce, { once: true });
      const prevEv = new WheelEvent("wheel", { deltaY: -120, bubbles: true, cancelable: true });
      active.dispatchEvent(prevEv);
      assert.isTrue(prevEv.defaultPrevented);

      // 3. Wheel at top of overscroll-behavior: contain child does not scroll active parent
      const containEv = new WheelEvent("wheel", { deltaY: -120, bubbles: true, cancelable: true });
      contained.dispatchEvent(containEv);
      assert.isFalse(containEv.defaultPrevented);

      // 4. Horizontal wheel on overflow-x: hidden vertical-only panel does not scroll hidden X
      const hiddenXEv = new WheelEvent("wheel", { deltaX: 160, bubbles: true, cancelable: true });
      active.dispatchEvent(hiddenXEv);
      assert.isFalse(hiddenXEv.defaultPrevented);

      assert.equal([{ top: 950, behavior: "smooth" }], calls);
      assert.equal(probesBefore, scrollByCalls.length);
    },
  );

  should("support negative scroll coordinates in RTL and column-reverse containers", () => {
    const rtl = createScrollableDiv(fixture, {
      width: 200,
      height: 100,
      contentWidth: 1000,
      contentHeight: 100,
      style: { direction: "rtl" },
    });
    const rtlCalls = [];
    stub(rtl, "scrollTo", (arg) => rtlCalls.push(arg));
    rtl.dispatchEvent(new Event("DOMActivate", { bubbles: true }));
    Scroller.scrollBy("x", -60, 1, true);
    assert.equal([{ left: -60, behavior: "smooth" }], rtlCalls);

    const colRev = createScrollableDiv(fixture, {
      width: 200,
      height: 100,
      contentWidth: 200,
      contentHeight: 1000,
      style: { display: "flex", flexDirection: "column-reverse" },
    });
    const colRevCalls = [];
    stub(colRev, "scrollTo", (arg) => colRevCalls.push(arg));
    colRev.dispatchEvent(new Event("DOMActivate", { bubbles: true }));
    Scroller.scrollBy("y", -60, 1, true);
    assert.equal([{ top: -60, behavior: "smooth" }], colRevCalls);

    const wrapRev = createScrollableDiv(fixture, {
      width: 200,
      height: 100,
      contentWidth: 200,
      contentHeight: 1000,
      style: { display: "flex", flexFlow: "row wrap-reverse" },
    });
    const wrapRevCalls = [];
    stub(wrapRev, "scrollTo", (arg) => wrapRevCalls.push(arg));
    wrapRev.dispatchEvent(new Event("DOMActivate", { bubbles: true }));
    Scroller.scrollBy("y", -60, 1, true);
    assert.equal([{ top: -60, behavior: "smooth" }], wrapRevCalls);
  });

  should("use directional smooth scrollBy on mandatory scroll-snap containers", () => {
    const snap = document.createElement("div");
    Object.assign(snap.style, {
      display: "flex",
      width: "300px",
      height: "100px",
      overflowX: "auto",
      scrollSnapType: "x mandatory",
    });
    snap.innerHTML =
      `<div style="flex:0 0 300px;scroll-snap-align:start">1</div><div style="flex:0 0 300px;scroll-snap-align:start">2</div>`;
    fixture.appendChild(snap);

    const scrollToCalls = [];
    const smoothScrollByCalls = [];
    const origScrollBy = snap.scrollBy.bind(snap);
    stub(snap, "scrollTo", (arg) => scrollToCalls.push(arg));
    stub(snap, "scrollBy", (arg) => {
      if (arg && arg.behavior === "smooth") smoothScrollByCalls.push(arg);
      return origScrollBy(arg);
    });
    snap.dispatchEvent(new Event("DOMActivate", { bubbles: true }));

    Scroller.scrollBy("x", 60, 1, true);
    assert.equal(0, scrollToCalls.length);
    assert.equal([{ left: 60, behavior: "smooth" }], smoothScrollByCalls);
  });

  should("finish a single tap on compositor without starting hold cruise on quick keyup", () => {
    const scroller = createScrollableDiv(fixture, { height: 200, contentHeight: 2000 });
    const scrollToCalls = [];
    let scheduledTimer = null;
    let clearedTimer = null;
    let rafCount = 0;
    stub(scroller, "scrollTo", (arg) => scrollToCalls.push(arg));
    stub(globalThis, "setTimeout", (fn, delay) => {
      scheduledTimer = { fn, delay, id: 101 };
      return 101;
    });
    stub(globalThis, "clearTimeout", (id) => {
      clearedTimer = id;
    });
    stub(globalThis, "requestAnimationFrame", () => {
      rafCount += 1;
      return rafCount;
    });
    scroller.dispatchEvent(new Event("DOMActivate", { bubbles: true }));

    dispatchKeyEvent("keydown", "j", { repeat: false });
    Scroller.scrollBy("y", 60, 1, true);
    assert.equal([{ top: 60, behavior: "smooth" }], scrollToCalls);
    assert.isTrue(scheduledTimer != null && scheduledTimer.delay === 110);

    dispatchKeyEvent("keyup", "j");
    assert.equal(101, clearedTimer);
    assert.equal(0, rafCount);
    assert.equal([{ top: 60, behavior: "smooth" }], scrollToCalls);
  });

  should(
    "brake in-flight native scroll if keyup or blur happens right after hold promotion",
    () => {
      const scroller = createScrollableDiv(fixture, { height: 200, contentHeight: 4000 });
      const scrollToCalls = [];
      const rafCallbacks = [];
      stub(scroller, "scrollTo", (arg) => scrollToCalls.push(arg));
      stub(globalThis, "setTimeout", () => 505);
      stub(globalThis, "clearTimeout", () => {});
      stub(globalThis, "requestAnimationFrame", (fn) => {
        rafCallbacks.push(fn);
        return rafCallbacks.length;
      });
      scroller.dispatchEvent(new Event("DOMActivate", { bubbles: true }));

      dispatchKeyEvent("keydown", "d", { repeat: false });
      Scroller.scrollBy("y", 400, 1, true);
      scroller.scrollTop = 165;
      // Early repeat promotes hold; keyup arrives before cruise rAF writes any scrollBy
      dispatchKeyEvent("keydown", "d", { repeat: true });
      dispatchKeyEvent("keyup", "d");

      assert.equal(
        [
          { top: 400, behavior: "smooth" },
          { behavior: "instant", top: 165 },
        ],
        scrollToCalls,
      );

      // Same for blur right after hold promotion (including 1-frame confirmation brake)
      scrollToCalls.length = 0;
      rafCallbacks.length = 0;
      scroller.scrollTop = 200;
      dispatchKeyEvent("keydown", "d", { repeat: false });
      Scroller.scrollBy("y", 400, 1, true);
      scroller.scrollTop = 280;
      dispatchKeyEvent("keydown", "d", { repeat: true });
      const blurEvent = new FocusEvent("blur");
      Object.defineProperty(blurEvent, "target", { value: globalThis });
      handlerStack.bubbleEvent("blur", blurEvent);
      // Run confirmation rAF
      const confirmRaf = rafCallbacks[rafCallbacks.length - 1];
      confirmRaf(16);
      assert.equal(
        [
          { top: 600, behavior: "smooth" },
          { behavior: "instant", top: 280 },
          { behavior: "instant", top: 280 },
        ],
        scrollToCalls,
      );
    },
  );

  should(
    "hand off held key cleanly to clamped rAF cruise and chain to parent at inner edge",
    () => {
      const outer = createScrollableDiv(fixture, { height: 300, contentHeight: 4000 });
      const inner = createScrollableDiv(outer.firstElementChild, {
        height: 150,
        contentHeight: 350,
      });
      inner.scrollTop = 180; // only 20px left in inner container (max = 200)
      const scrollToCalls = [];
      let scheduledHold = null;
      const rafCallbacks = [];
      stub(inner, "scrollTo", (arg) => scrollToCalls.push(arg));
      stub(globalThis, "setTimeout", (fn, delay) => {
        scheduledHold = { fn, delay };
        return 202;
      });
      stub(globalThis, "clearTimeout", () => {});
      stub(globalThis, "requestAnimationFrame", (fn) => {
        rafCallbacks.push(fn);
        return rafCallbacks.length;
      });
      inner.dispatchEvent(new Event("DOMActivate", { bubbles: true }));

      dispatchKeyEvent("keydown", "j", { repeat: false });
      Scroller.scrollBy("y", 60, 1, true);
      assert.equal([{ top: 200, behavior: "smooth" }], scrollToCalls);
      inner.scrollTop = 200; // inner reached its bottom

      // Hold timer fires -> rAF cruise tries inner, chains onto outer seamlessly
      scheduledHold.fn();
      rafCallbacks.shift()(100);
      rafCallbacks.shift()(116.67);
      const afterNormalFrame = outer.scrollTop;
      assert.isTrue(afterNormalFrame >= 9 && afterNormalFrame <= 12);

      // OS repeat keydown must NOT re-issue scrollTo({ behavior: "smooth" })
      dispatchKeyEvent("keydown", "j", { repeat: true });
      Scroller.scrollBy("y", 60, 1, true);
      assert.equal(1, scrollToCalls.length);

      // 200ms stall is clamped so single-frame jump stays bounded (< 35px)
      rafCallbacks.shift()(316.67);
      const stalledDelta = outer.scrollTop - afterNormalFrame;
      assert.isTrue(stalledDelta > 0 && stalledDelta <= 35);

      // Keyup stops cruise immediately
      const beforeKeyup = outer.scrollTop;
      dispatchKeyEvent("keyup", "j");
      rafCallbacks.shift()(333.34);
      assert.equal(beforeKeyup, outer.scrollTop);
      assert.equal(0, rafCallbacks.length);
    },
  );

  should("ignore repeat keydowns on Scroller.scrollTo so holding G does not abort scroll", () => {
    const scroller = createScrollableDiv(fixture, { height: 200, contentHeight: 50000 });
    const scrollToCalls = [];
    const scrollByCalls = [];
    const origScrollBy = scroller.scrollBy.bind(scroller);
    stub(scroller, "scrollTo", (arg) => scrollToCalls.push(arg));
    stub(scroller, "scrollBy", (arg) => {
      scrollByCalls.push(arg);
      return origScrollBy(arg);
    });
    scroller.dispatchEvent(new Event("DOMActivate", { bubbles: true }));

    dispatchKeyEvent("keydown", "G", { code: "KeyG", repeat: false });
    Scroller.scrollTo("y", "max");
    assert.equal([{ top: 49800, behavior: "smooth" }], scrollToCalls);
    const probesAfterFirstG = scrollByCalls.length;

    // Repeat G after >450ms must NOT run +/-1px doesScroll probe or interrupt scrollTo
    dispatchKeyEvent("keydown", "G", { code: "KeyG", repeat: true });
    Scroller.scrollTo("y", "max");
    assert.equal(probesAfterFirstG, scrollByCalls.length);
    assert.equal(1, scrollToCalls.length);
  });

  should("deactivate offscreen inner container before next scroll command", () => {
    const outer = createScrollableDiv(fixture, { height: 300, contentHeight: 3000 });
    const inner = createScrollableDiv(outer.firstElementChild, {
      height: 100,
      contentHeight: 600,
    });
    inner.scrollTop = 500; // at bottom of inner
    inner.dispatchEvent(new Event("DOMActivate", { bubbles: true }));

    // Simulate outer scrolling inner completely offscreen above viewport
    outer.scrollTop = 400;
    stub(inner, "getBoundingClientRect", () => ({
      top: -400,
      bottom: -300,
      left: 0,
      right: 300,
      width: 300,
      height: 100,
    }));
    const outerCalls = [];
    const innerCalls = [];
    stub(outer, "scrollTo", (arg) => outerCalls.push(arg));
    stub(inner, "scrollTo", (arg) => innerCalls.push(arg));

    Scroller.scrollBy("y", -60, 1, true);
    assert.equal(0, innerCalls.length);
    assert.equal([{ top: 340, behavior: "smooth" }], outerCalls);
  });

  should(
    "avoid instant 1px probe jolts in doesScroll while smooth scrolling an inner container",
    () => {
      const scroller = createScrollableDiv(fixture);
      const scrollToCalls = [];
      const scrollByCalls = [];
      const origScrollBy = scroller.scrollBy.bind(scroller);
      stub(scroller, "scrollTo", (arg) => scrollToCalls.push(arg));
      stub(scroller, "scrollBy", (arg) => {
        scrollByCalls.push(arg);
        return origScrollBy(arg);
      });
      scroller.dispatchEvent(new Event("DOMActivate", { bubbles: true }));

      Scroller.scrollBy("y", 60, 1, true);
      scroller.scrollTop = 18;
      Scroller.scrollBy("y", 60, 1, true);

      // First call probed with doesScroll (+/-1); second call skipped +/-1 probe entirely
      assert.equal(2, scrollByCalls.length);
      assert.equal(
        [{ top: 60, behavior: "smooth" }, { top: 120, behavior: "smooth" }],
        scrollToCalls,
      );
    },
  );

  should("ignore stale scrollend from +/-1px probe before smooth animation completes", () => {
    const scroller = createScrollableDiv(fixture, {
      width: 200,
      height: 200,
      contentWidth: 1200,
      contentHeight: 1200,
    });
    const scrollToCalls = [];
    stub(scroller, "scrollTo", (arg) => scrollToCalls.push(arg));
    scroller.dispatchEvent(new Event("DOMActivate", { bubbles: true }));

    Scroller.scrollBy("y", 60, 1, true);
    // Simulate stale scrollend from initial +/-1px probe arriving while still at scrollTop=0
    scroller.dispatchEvent(new Event("scrollend"));
    // Orthogonal x tap immediately after must still preserve y=60 target and skip +/-1 probe
    Scroller.scrollBy("x", 60, 1, true);

    assert.equal(
      [
        { top: 60, behavior: "smooth" },
        { left: 60, behavior: "smooth", top: 60 },
      ],
      scrollToCalls,
    );
  });

  should("brake promoted hold when another key such as Shift is pressed", () => {
    const scroller = createScrollableDiv(fixture, { height: 200, contentHeight: 4000 });
    const scrollToCalls = [];
    stub(scroller, "scrollTo", (arg) => scrollToCalls.push(arg));
    let scheduledHold = null;
    stub(globalThis, "setTimeout", (fn) => {
      scheduledHold = fn;
      return 606;
    });
    stub(globalThis, "clearTimeout", () => {});
    stub(globalThis, "requestAnimationFrame", () => 1);
    scroller.dispatchEvent(new Event("DOMActivate", { bubbles: true }));

    dispatchKeyEvent("keydown", "d", { repeat: false });
    Scroller.scrollBy("y", 2000, 1, true);
    scheduledHold();
    scroller.scrollTop = 761;
    dispatchKeyEvent("keydown", "Shift", { code: "ShiftLeft", repeat: false });

    assert.equal(
      [
        { top: 2000, behavior: "smooth" },
        { behavior: "instant", top: 761 },
      ],
      scrollToCalls,
    );
  });

  should("anchor absolute Scroller.scrollTo (counted gg) to currentPos, not prior target", () => {
    const scroller = createScrollableDiv(fixture, { height: 200, contentHeight: 3000 });
    scroller.scrollTop = 1700;
    const calls = [];
    stub(scroller, "scrollTo", (arg) => calls.push(arg));
    scroller.dispatchEvent(new Event("DOMActivate", { bubbles: true }));

    Scroller.scrollBy("y", -860, 1, true); // target = 840
    scroller.scrollTop = 1080;
    Scroller.scrollTo("y", 480); // e.g. 9gg -> must target exact 480, not 240

    assert.equal(
      [
        { top: 840, behavior: "smooth" },
        { top: 480, behavior: "smooth" },
      ],
      calls,
    );
  });

  should("queue rapid same-direction taps on scroll-snap containers until scrollend", () => {
    const snap = document.createElement("div");
    Object.assign(snap.style, {
      display: "flex",
      width: "320px",
      height: "100px",
      overflowX: "auto",
      scrollSnapType: "x mandatory",
    });
    snap.innerHTML =
      `<div style="flex:0 0 320px;scroll-snap-align:start">1</div><div style="flex:0 0 320px;scroll-snap-align:start">2</div><div style="flex:0 0 320px;scroll-snap-align:start">3</div>`;
    fixture.appendChild(snap);

    const smoothCalls = [];
    const origScrollBy = snap.scrollBy.bind(snap);
    stub(snap, "scrollBy", (arg) => {
      if (arg && arg.behavior === "smooth") smoothCalls.push(arg);
      return origScrollBy(arg);
    });
    snap.dispatchEvent(new Event("DOMActivate", { bubbles: true }));

    Scroller.scrollBy("x", 60, 1, true);
    // Stale probe scrollend at scrollLeft=0 must be ignored
    snap.dispatchEvent(new Event("scrollend"));
    // Rapid second tap while in flight queues instead of interrupting
    Scroller.scrollBy("x", 60, 1, true);
    assert.equal([{ left: 60, behavior: "smooth" }], smoothCalls);

    // First snap completes at 320 -> queued second step fires
    snap.scrollLeft = 320;
    snap.dispatchEvent(new Event("scrollend"));
    assert.equal(
      [
        { left: 60, behavior: "smooth" },
        { left: 60, behavior: "smooth" },
      ],
      smoothCalls,
    );

    // Reversing at origin (llh while scrollLeft is still 0) brakes and clears queued steps
    snap.scrollLeft = 0;
    snap.dispatchEvent(new Event("scrollend"));
    smoothCalls.length = 0;
    const brakeCalls = [];
    stub(snap, "scrollTo", (arg) => brakeCalls.push(arg));
    Scroller.scrollBy("x", 60, 1, true);
    Scroller.scrollBy("x", 60, 1, true);
    Scroller.scrollBy("x", -60, 1, true);
    assert.equal([{ behavior: "instant", left: 0 }], brakeCalls);
  });

  should(
    "not cancel vertical smooth scroll on vertical-only inner container when pressing l",
    () => {
      const outer = createScrollableDiv(fixture, {
        width: 300,
        height: 300,
        contentWidth: 1200,
        contentHeight: 1200,
      });
      const inner = createScrollableDiv(outer.firstElementChild, {
        width: 200,
        height: 200,
        contentWidth: 200,
        contentHeight: 1200,
      });
      const innerScrollByCalls = [];
      const origInnerScrollBy = inner.scrollBy.bind(inner);
      stub(inner, "scrollBy", (arg) => {
        innerScrollByCalls.push(arg);
        return origInnerScrollBy(arg);
      });
      const innerScrollToCalls = [];
      const outerScrollToCalls = [];
      stub(inner, "scrollTo", (arg) => innerScrollToCalls.push(arg));
      stub(outer, "scrollTo", (arg) => outerScrollToCalls.push(arg));
      inner.dispatchEvent(new Event("DOMActivate", { bubbles: true }));

      Scroller.scrollBy("y", 60, 1, true);
      const probesAfterJ = innerScrollByCalls.length;
      Scroller.scrollBy("x", 60, 1, true);

      assert.equal(probesAfterJ, innerScrollByCalls.length);
      assert.equal([{ top: 60, behavior: "smooth" }], innerScrollToCalls);
      assert.equal([{ left: 60, behavior: "smooth" }], outerScrollToCalls);
    },
  );

  should("compute vertical writing-mode + RTL bounds correctly", () => {
    const vrl = createScrollableDiv(fixture, {
      width: 200,
      height: 200,
      contentWidth: 1000,
      contentHeight: 1000,
      style: { writingMode: "vertical-rl", direction: "rtl" },
    });
    const vrlCalls = [];
    stub(vrl, "scrollTo", (arg) => vrlCalls.push(arg));
    vrl.dispatchEvent(new Event("DOMActivate", { bubbles: true }));
    Scroller.scrollBy("y", -60, 1, true);
    assert.equal([{ top: -60, behavior: "smooth" }], vrlCalls);

    const vlr = createScrollableDiv(fixture, {
      width: 200,
      height: 200,
      contentWidth: 1000,
      contentHeight: 1000,
      style: { writingMode: "vertical-lr", direction: "rtl" },
    });
    const vlrCalls = [];
    stub(vlr, "scrollTo", (arg) => vlrCalls.push(arg));
    vlr.dispatchEvent(new Event("DOMActivate", { bubbles: true }));
    Scroller.scrollBy("x", 60, 1, true);
    assert.equal([{ left: 60, behavior: "smooth" }], vlrCalls);
  });

  should("deactivate inner container clipped out of an outer scroller within viewport", () => {
    const outer = createScrollableDiv(fixture, { height: 230, contentHeight: 2000 });
    const inner = createScrollableDiv(outer.firstElementChild, {
      height: 120,
      contentHeight: 800,
    });
    inner.scrollTop = 660;
    outer.scrollTop = 180;
    inner.dispatchEvent(new Event("DOMActivate", { bubbles: true }));

    // Inner sits at y=220..340 (inside window) while outer viewport is y=400..630 (clipped!)
    stub(outer, "getBoundingClientRect", () => ({
      top: 400,
      bottom: 630,
      left: 0,
      right: 300,
      width: 300,
      height: 230,
    }));
    stub(inner, "getBoundingClientRect", () => ({
      top: 220,
      bottom: 340,
      left: 0,
      right: 300,
      width: 300,
      height: 120,
    }));
    const outerCalls = [];
    const innerCalls = [];
    stub(outer, "scrollTo", (arg) => outerCalls.push(arg));
    stub(inner, "scrollTo", (arg) => innerCalls.push(arg));

    Scroller.scrollBy("y", -60, 1, true);
    assert.equal(0, innerCalls.length);
    assert.equal([{ top: 120, behavior: "smooth" }], outerCalls);
  });

  should("not chain hold-cruise past overscroll-behavior: contain or overflow: hidden", () => {
    const outer = createScrollableDiv(fixture, { height: 300, contentHeight: 4000 });
    const inner = createScrollableDiv(outer.firstElementChild, {
      height: 150,
      contentHeight: 350,
      style: { overscrollBehaviorY: "contain" },
    });
    inner.scrollTop = 180;
    let scheduledHold = null;
    const rafCallbacks = [];
    stub(inner, "scrollTo", () => {});
    stub(globalThis, "setTimeout", (fn) => {
      scheduledHold = fn;
      return 707;
    });
    stub(globalThis, "clearTimeout", () => {});
    stub(globalThis, "requestAnimationFrame", (fn) => {
      rafCallbacks.push(fn);
      return rafCallbacks.length;
    });
    inner.dispatchEvent(new Event("DOMActivate", { bubbles: true }));

    dispatchKeyEvent("keydown", "j", { repeat: false });
    Scroller.scrollBy("y", 60, 1, true);
    inner.scrollTop = 200;
    scheduledHold();
    rafCallbacks.shift()(100);
    rafCallbacks.shift()(116.67);
    assert.equal(0, outer.scrollTop);
  });

  should("not treat a visible position: fixed panel inside overflow: hidden as clipped out", () => {
    const clipper = document.createElement("div");
    Object.assign(clipper.style, {
      overflow: "hidden",
      width: "200px",
      height: "80px",
    });
    const panel = createScrollableDiv(clipper, {
      width: 240,
      height: 200,
      contentHeight: 1200,
      style: {
        position: "fixed",
        top: "260px",
        left: "40px",
      },
    });
    fixture.appendChild(clipper);
    const panelCalls = [];
    stub(panel, "scrollTo", (arg) => panelCalls.push(arg));
    panel.dispatchEvent(new Event("DOMActivate", { bubbles: true }));

    Scroller.scrollBy("y", 60, 1, true);
    assert.equal([{ top: 60, behavior: "smooth" }], panelCalls);
  });
});
