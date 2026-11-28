const createScrollableDiv = (fixture, { height = 200, contentHeight = 1200 } = {}) => {
  const element = document.createElement("div");
  Object.assign(element.style, {
    display: "block",
    width: "300px",
    height: `${height}px`,
    overflow: "auto",
  });
  element.innerHTML = `<div style="height:${contentHeight}px">Scrollable content</div>`;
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

context("Pinterest native smooth scrolling", () => {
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
  });

  teardown(() => {
    Scroller.reset();
    fixture.innerHTML = "";
    fixture.removeAttribute("style");
    Mode.reset();
    handlerStack.reset();
    document.scrollingElement.scrollTop = 0;
  });

  should("match only Pinterest hostnames", () => {
    assert.isTrue(Scroller.isNativeSmoothScrollHost("pinterest.com"));
    assert.isTrue(Scroller.isNativeSmoothScrollHost("www.pinterest.com"));
    assert.isTrue(Scroller.isNativeSmoothScrollHost("jp.pinterest.com"));
    assert.isTrue(Scroller.isNativeSmoothScrollHost("pinterest.jp"));
    assert.isTrue(Scroller.isNativeSmoothScrollHost("www.pinterest.co.uk"));
    assert.isTrue(Scroller.isNativeSmoothScrollHost("pinterest.com.au"));
    assert.isFalse(Scroller.isNativeSmoothScrollHost("example.com"));
    assert.isFalse(Scroller.isNativeSmoothScrollHost("notpinterest.com"));
    assert.isFalse(Scroller.isNativeSmoothScrollHost("pinterest.example.com"));
    assert.isFalse(Scroller.isNativeSmoothScrollHost("localhost"));
  });

  should("not use native smooth scrollTo on non-Pinterest hosts", () => {
    const scroller = createScrollableDiv(fixture);
    const calls = [];
    stub(scroller, "scrollTo", (arg) => calls.push(arg));
    stub(globalThis, "requestAnimationFrame", () => 1);
    // Activate scroller directly via DOMActivate / focusable selection
    scroller.dispatchEvent(new Event("DOMActivate", { bubbles: true }));
    Scroller.scrollBy("y", 60, 1, true);
    assert.equal(0, calls.length);
  });

  should("use instant performScroll on Pinterest when smoothScroll is disabled", () => {
    stub(Scroller, "isNativeSmoothScrollHost", () => true);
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

  should("accumulate rapid taps and clamp to max scroll on Pinterest", () => {
    stub(Scroller, "isNativeSmoothScrollHost", () => true);
    const scroller = createScrollableDiv(fixture, { height: 200, contentHeight: 350 });
    const calls = [];
    stub(scroller, "scrollTo", (arg) => calls.push(arg));
    scroller.dispatchEvent(new Event("DOMActivate", { bubbles: true }));

    Scroller.scrollBy("y", 60, 1, true);
    // Simulate smooth scroll having moved only 20px when the second tap arrives
    scroller.scrollTop = 20;
    Scroller.scrollBy("y", 60, 1, true);
    // Third tap pushes past maxScroll (350 - 200 = 150)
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
    stub(Scroller, "isNativeSmoothScrollHost", () => true);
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

  should(
    "not cancel single discrete tap on keyup, but brake immediately after held repeats",
    () => {
      stub(Scroller, "isNativeSmoothScrollHost", () => true);
      const scroller = createScrollableDiv(fixture, { height: 200, contentHeight: 2000 });
      const calls = [];
      stub(scroller, "scrollTo", (arg) => calls.push(arg));
      scroller.dispatchEvent(new Event("DOMActivate", { bubbles: true }));

      // Single tap: keydown -> scroll -> keyup must NOT issue instant brake
      dispatchKeyEvent("keydown", "j", { repeat: false });
      Scroller.scrollBy("y", 60, 1, true);
      dispatchKeyEvent("keyup", "j");
      assert.equal([{ top: 60, behavior: "smooth" }], calls);

      // Held key: initial keydown, repeat keydowns advance target (capped), keyup brakes
      calls.length = 0;
      scroller.scrollTop = 100;
      dispatchKeyEvent("keydown", "j", { repeat: false });
      Scroller.scrollBy("y", 60, 1, true);
      for (let i = 0; i < 6; i++) {
        dispatchKeyEvent("keydown", "j", { repeat: true });
        Scroller.scrollBy("y", 60, 1, true);
      }
      scroller.scrollTop = 212;
      dispatchKeyEvent("keyup", "j");

      const lastCall = calls[calls.length - 1];
      assert.equal({ top: 212, behavior: "instant" }, lastCall);
      // Lead distance during repeat from scrollTop=100 was capped at 180 (100 + 180 = 280)
      assert.isTrue(calls.slice(0, -1).every((c) => c.behavior === "smooth" && c.top <= 280));

      // Starting a new scroll before the confirmation rAF runs must cancel the pending brake
      let rafCallback = null;
      stub(globalThis, "requestAnimationFrame", (fn) => {
        rafCallback = fn;
        return 1;
      });
      calls.length = 0;
      scroller.scrollTop = 220;
      dispatchKeyEvent("keydown", "j", { repeat: false });
      Scroller.scrollBy("y", 60, 1, true);
      dispatchKeyEvent("keydown", "j", { repeat: true });
      Scroller.scrollBy("y", 60, 1, true);
      scroller.scrollTop = 260;
      dispatchKeyEvent("keyup", "j");
      dispatchKeyEvent("keydown", "j", { repeat: false });
      Scroller.scrollBy("y", 60, 1, true);
      const countBeforeRaf = calls.length;
      if (rafCallback) rafCallback();
      assert.equal(countBeforeRaf, calls.length);
    },
  );

  should(
    "avoid instant 1px probe jolts in doesScroll while smooth scrolling an inner container",
    () => {
      stub(Scroller, "isNativeSmoothScrollHost", () => true);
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
});
