// activatedElement is different from document.activeElement -- the latter seems to be reserved
// mostly for input elements. This mechanism allows us to decide whether to scroll a div or to
// scroll the whole document.
let activatedElement = null;

// Previously, the main scrolling element was document.body. If the "experimental web platform
// features" flag is enabled, then we need to use document.scrollingElement instead. There's an
// explanation in #2168: https://github.com/philc/vimium/pull/2168#issuecomment-236488091

const getScrollingElement = () =>
  getSpecialScrollingElement() || document.scrollingElement || document.body;

const nativeSmoothScrollHostPattern = /(^|\.)pinterest\.(?:com|[a-z]{2}|(?:co|com)\.[a-z]{2})$/i;

const usesNativeSmoothScroll = () => Boolean(Settings.get("smoothScroll"));

const HOLD_CRUISE_DELAY_SHORT_MS = 110;
const HOLD_CRUISE_DELAY_LONG_MS = 180;
const MAX_CRUISE_FRAME_MS = 34;

// Return 0, -1 or 1: the sign of the argument.
// NOTE(smblott; 2014/12/17) We would like to use Math.sign(). However, according to this site
// (https://developer.mozilla.org/en-US/docs/Web/JavaScript/Reference/Global_Objects/Math/sign)
// Math.sign() was only introduced in Chrome 38. This caused problems in R1.48 for users with old
// Chrome installations. We can replace this with Math.sign() at some point.
// TODO(philc): 2020-04-28: now we can make this replacement.
const getSign = function (val) {
  if (!val) {
    return 0;
  } else {
    if (val < 0) {
      return -1;
    } else {
      return 1;
    }
  }
};

const scrollProperties = {
  x: {
    axisName: "scrollLeft",
    max: "scrollWidth",
    viewSize: "clientWidth",
  },
  y: {
    axisName: "scrollTop",
    max: "scrollHeight",
    viewSize: "clientHeight",
  },
};

// Translate a scroll request into a number (which will be interpreted by `scrollBy` as a relative
// amount, or by `scrollTo` as an absolute amount). :direction must be "x" or "y". :amount may be
// either a number (in which case it is simply returned) or a string. If :amount is a string, then
// it is either "max" (meaning the height or width of element), or "viewSize". In both cases, we
// look up and return the requested amount, either in `element` or in `window`, as appropriate.
const getDimension = function (el, direction, amount) {
  if (Utils.isString(amount)) {
    const name = amount;
    // the clientSizes of the body are the dimensions of the entire page, but the viewport should
    // only be the part visible through the window
    if ((name === "viewSize") && (el === getScrollingElement())) {
      // TODO(smblott) Should we not be returning the width/height of element, here?
      return (direction === "x") ? globalThis.innerWidth : globalThis.innerHeight;
    } else {
      return el[scrollProperties[direction][name]];
    }
  } else {
    return amount;
  }
};

// Perform a scroll. Return true if we successfully scrolled by any amount, and false otherwise.
const performScroll = function (element, direction, amount) {
  const axisName = scrollProperties[direction].axisName;
  const before = element[axisName];
  if (element.scrollBy) {
    const scrollArg = { behavior: "instant" };
    scrollArg[direction === "x" ? "left" : "top"] = amount;
    element.scrollBy(scrollArg);
  } else {
    element[axisName] += amount;
  }
  return element[axisName] !== before;
};

// Test whether `element` should be scrolled. E.g. hidden elements should not be scrolled.
const shouldScroll = function (element, direction) {
  const computedStyle = globalThis.getComputedStyle(element);
  // Elements with `overflow: hidden` must not be scrolled.
  if (computedStyle.getPropertyValue(`overflow-${direction}`) === "hidden") {
    return false;
  }
  // Elements which are not visible should not be scrolled.
  if (["hidden", "collapse"].includes(computedStyle.getPropertyValue("visibility"))) {
    return false;
  }
  if (computedStyle.getPropertyValue("display") === "none") {
    return false;
  }
  return true;
};

const getScrollBounds = function (element, direction) {
  const { axisName, max, viewSize } = scrollProperties[direction];
  const viewportSize = element[viewSize] ||
    (direction === "x" ? globalThis.innerWidth : globalThis.innerHeight);
  const extent = Math.max(0, element[max] - viewportSize);
  const currentPos = element[axisName];
  if (currentPos < 0) {
    return { min: -extent, max: 0 };
  }
  const style = globalThis.getComputedStyle(element);
  const isFlex = style.display === "flex" || style.display === "inline-flex";
  const isColFlex = isFlex && style.flexDirection.startsWith("column");
  const wrapRev = isFlex && style.flexWrap === "wrap-reverse";
  const writingMode = style.writingMode || "horizontal-tb";
  const rtl = style.direction === "rtl";
  const isVertical = writingMode === "vertical-rl" || writingMode === "vertical-lr" ||
    writingMode === "sideways-rl" || writingMode === "sideways-lr";
  let negative = false;
  if (!isVertical) {
    if (direction === "x") {
      const rowRev = isFlex && style.flexDirection === "row-reverse";
      const crossRev = isColFlex && wrapRev;
      negative = (rtl !== rowRev) !== crossRev;
    } else if (direction === "y") {
      const colRev = isFlex && style.flexDirection === "column-reverse";
      const crossRev = isFlex && !isColFlex && wrapRev;
      negative = colRev !== crossRev;
    }
  } else if (direction === "x") {
    const blockNeg = writingMode === "vertical-rl" || writingMode === "sideways-rl";
    const colRev = isFlex && style.flexDirection === "column-reverse";
    const crossRev = isFlex && !isColFlex && wrapRev;
    negative = (blockNeg !== colRev) !== crossRev;
  } else if (direction === "y") {
    const inlineNeg = (writingMode === "sideways-lr") !== rtl;
    const rowRev = isFlex && style.flexDirection === "row-reverse";
    const crossRev = isColFlex && wrapRev;
    negative = (inlineNeg !== rowRev) !== crossRev;
  }
  return negative ? { min: -extent, max: 0 } : { min: 0, max: extent };
};

const hasScrollSnapOnAxis = function (element, direction) {
  const style = globalThis.getComputedStyle(element);
  const snap = (style.scrollSnapType || "").trim();
  if (!snap || snap === "none") return false;
  const axisToken = snap.split(/\s+/)[0];
  if (axisToken === "both" || axisToken === direction) return true;
  const writingMode = style.writingMode || "";
  const isVerticalWriting = writingMode.startsWith("vertical") ||
    writingMode.startsWith("sideways");
  if (axisToken === "inline") return isVerticalWriting ? direction === "y" : direction === "x";
  if (axisToken === "block") return isVerticalWriting ? direction === "x" : direction === "y";
  return false;
};

const getScrollEventTarget = function (element) {
  return element === document.scrollingElement ? document : element;
};

// Test whether element does actually scroll in the direction required when asked to do so. Due to
// chrome bug 110149, scrollHeight and clientHeight cannot be used to reliably determine whether an
// element will scroll. Instead, we scroll the element by 1 or -1 and see if it moved (then put it
// back). :factor is the factor by which :scrollBy and :scrollTo will later scale the scroll amount.
// :factor can be negative, so we need it here in order to decide whether we should test a forward
// scroll or a backward scroll.
// Bug last verified in Chrome 38.0.2125.104.
const doesScroll = function (element, direction, amount, factor) {
  // amount is treated as a relative amount, which is correct for relative scrolls. For absolute
  // scrolls (only gg, G, and friends), amount can be either a string ("max" or "viewSize") or zero.
  // In the former case, we're definitely scrolling forwards, so any positive value will do for
  // delta. In the latter, we're definitely scrolling backwards, so a delta of -1 will do. For
  // absolute scrolls, factor is always 1.
  const signedAmount = (factor * getDimension(element, direction, amount)) || -1;
  if (usesNativeSmoothScroll() && NativeSmoothScroller.isElementActive(element)) {
    return NativeSmoothScroller.canContinueOn(element, direction, signedAmount);
  }
  const delta = getSign(signedAmount); // 1 or -1
  const didMove = performScroll(element, direction, delta) &&
    performScroll(element, direction, -delta);
  if (didMove) {
    NativeSmoothScroller.noteProbeScroll(element);
  }
  return didMove;
};

const isScrollableElement = function (element, direction, amount, factor) {
  if (direction == null) direction = "y";
  if (amount == null) amount = 1;
  if (factor == null) factor = 1;
  return doesScroll(element, direction, amount, factor) && shouldScroll(element, direction);
};

// From element and its parents, find the first which we should scroll and which does scroll.
const findScrollableElement = function (element, direction, amount, factor) {
  while (
    (element !== getScrollingElement()) && !isScrollableElement(element, direction, amount, factor)
  ) {
    element = DomUtils.getContainingElement(element) || getScrollingElement();
  }
  return element;
};

// On some pages, the scrolling element is not actually scrollable. Here, we search the document for
// the largest visible element which does scroll vertically. This is used to initialize
// activatedElement. See #1358.
const firstScrollableElement = function (element = null) {
  let child;
  if (!element) {
    const scrollingElement = getScrollingElement();
    if (doesScroll(scrollingElement, "y", 1, 1) || doesScroll(scrollingElement, "y", -1, 1)) {
      return scrollingElement;
    } else {
      element = document.body || getScrollingElement();
    }
  }

  if (doesScroll(element, "y", 1, 1) || doesScroll(element, "y", -1, 1)) {
    return element;
  } else {
    // children = children.filter (c) -> c.rect # Filter out non-visible elements.
    const children = Array.from(element.children)
      .map((c) => ({ "element": c, "rect": DomUtils.getVisibleClientRect(c) }))
      .filter((child) => child.rect); // Filter out non-visible elements.
    children.map((child) => child.area = child.rect.width * child.rect.height);
    for (child of children.sort((a, b) => b.area - a.area)) { // Largest to smallest by visible area.
      const el = firstScrollableElement(child.element);
      if (el) {
        return el;
      }
    }
    return null;
  }
};

const createsFixedContainingBlock = function (style) {
  return (style.transform && style.transform !== "none") ||
    (style.translate && style.translate !== "none") ||
    (style.rotate && style.rotate !== "none") ||
    (style.scale && style.scale !== "none") ||
    (style.perspective && style.perspective !== "none") ||
    (style.filter && style.filter !== "none") ||
    (style.backdropFilter && style.backdropFilter !== "none") ||
    style.contentVisibility === "auto" ||
    style.contentVisibility === "hidden" ||
    /\b(paint|layout|strict|content)\b/.test(style.contain || "") ||
    /\b(transform|translate|rotate|scale|perspective|filter|backdrop-filter|contain)\b/.test(
      style.willChange || "",
    );
};

const getClippingContainingBlock = function (element) {
  const position = globalThis.getComputedStyle(element).position;
  let ancestor = DomUtils.getContainingElement(element);
  if (position === "fixed") {
    while (ancestor && ancestor !== document.documentElement) {
      if (createsFixedContainingBlock(globalThis.getComputedStyle(ancestor))) {
        return ancestor;
      }
      ancestor = DomUtils.getContainingElement(ancestor);
    }
    return null;
  }
  if (position === "absolute") {
    while (ancestor && ancestor !== document.documentElement) {
      const style = globalThis.getComputedStyle(ancestor);
      if (style.position !== "static" || createsFixedContainingBlock(style)) {
        return ancestor;
      }
      ancestor = DomUtils.getContainingElement(ancestor);
    }
    return null;
  }
  return ancestor;
};

const isElementClippedOut = function (element, fallbackElement) {
  const rect = element.getBoundingClientRect();
  if (
    (rect.bottom <= 0) || (rect.top >= globalThis.innerHeight) || (rect.right <= 0) ||
    (rect.left >= globalThis.innerWidth)
  ) {
    return true;
  }
  const scrollingRoot = document.scrollingElement;
  let ancestor = getClippingContainingBlock(element);
  while (ancestor && ancestor !== document.documentElement) {
    if (ancestor !== scrollingRoot) {
      const style = globalThis.getComputedStyle(ancestor);
      const clipsY = style.overflowY !== "visible";
      const clipsX = style.overflowX !== "visible";
      if (clipsX || clipsY) {
        const aRect = ancestor.getBoundingClientRect();
        if (clipsY && (rect.bottom <= aRect.top || rect.top >= aRect.bottom)) {
          return true;
        }
        if (clipsX && (rect.right <= aRect.left || rect.left >= aRect.right)) {
          return true;
        }
      }
    }
    if (ancestor === fallbackElement) break;
    ancestor = getClippingContainingBlock(ancestor);
  }
  return false;
};

const canChainScroll = function (fromElement, toElement, direction) {
  if (!toElement || toElement === fromElement) return false;
  let cur = fromElement;
  while (cur && cur !== toElement) {
    const ob = globalThis.getComputedStyle(cur).getPropertyValue(
      `overscroll-behavior-${direction}`,
    );
    if (ob === "contain" || ob === "none") return false;
    cur = DomUtils.getContainingElement(cur);
  }
  if (!shouldScroll(toElement, direction)) return false;
  if (
    toElement === document.scrollingElement && document.body &&
    !shouldScroll(document.body, direction)
  ) {
    return false;
  }
  return true;
};

const checkVisibility = function (element) {
  // If the activated element has been scrolled completely offscreen (or clipped out of a scrollable
  // ancestor), subsequent changes in its scroll position provide no visual feedback. Deactivate it
  // so subsequent scrolls affect the parent element.
  if (!activatedElement || activatedElement === element) return;
  if (isElementClippedOut(activatedElement, element)) {
    return activatedElement = element;
  }
};

const deactivateIfOffscreen = function (fallbackElement) {
  while (activatedElement && activatedElement !== fallbackElement) {
    if (isElementClippedOut(activatedElement, fallbackElement)) {
      activatedElement = DomUtils.getContainingElement(activatedElement) || fallbackElement;
    } else {
      break;
    }
  }
};

// Compositor-driven smooth scrolling for discrete scroll commands on all hosts.
// Tracks per-axis in-flight target coordinates so rapid taps accumulate cleanly, orthogonal axis
// switches preserve both animations, wheel/touch or scrollend immediately clear stale targets, and
// scroll-snap containers use directional smooth scrollBy (queuing rapid taps onto scrollend).
const NativeSmoothScroller = {
  ACTIVE_WINDOW_MS: 1500,
  STALE_SCROLLEND_GRACE_MS: 80,
  active: null,
  brakeToken: 0,
  brakeElement: null,
  probePendingTarget: null,
  scrollEndBinding: null,
  interruptListenersInstalled: false,

  noteProbeScroll(element) {
    this.probePendingTarget = getScrollEventTarget(element);
  },

  detachListeners() {
    if (this.scrollEndBinding) {
      const { target, listener } = this.scrollEndBinding;
      target.removeEventListener("scrollend", listener);
      this.scrollEndBinding = null;
    }
    if (this.interruptListenersInstalled) {
      globalThis.removeEventListener("wheel", this.onUserScrollInterrupt, false);
      globalThis.removeEventListener("touchstart", this.onUserScrollInterrupt, true);
      this.interruptListenersInstalled = false;
    }
  },

  isUserScrollableAxis(element, direction) {
    const prop = direction === "x" ? "overflowX" : "overflowY";
    const style = globalThis.getComputedStyle(element);
    const ov = style[prop];
    if (element === document.scrollingElement) {
      if (ov === "hidden" || ov === "clip") return false;
      if (element === document.documentElement && ov === "visible" && document.body) {
        const bodyOv = globalThis.getComputedStyle(document.body)[prop];
        if (bodyOv === "hidden" || bodyOv === "clip") return false;
      }
      return true;
    }
    return ov === "auto" || ov === "scroll" || ov === "overlay";
  },

  getEventElementPath(event) {
    if (event && typeof event.composedPath === "function") {
      const elements = event.composedPath().filter((node) => node instanceof Element);
      if (elements.length > 0) return elements;
    }
    const elements = [];
    let cur = event?.target instanceof Element ? event.target : event?.target?.parentElement;
    while (cur) {
      elements.push(cur);
      cur = DomUtils.getContainingElement(cur);
    }
    return elements;
  },

  onUserScrollInterrupt(event) {
    if (!NativeSmoothScroller.active) return;
    const { element, axes, snapAxis } = NativeSmoothScroller.active;

    if (event && event.type === "wheel") {
      // Ignore wheel events already consumed by the page or pinch-zoom gestures.
      if (event.defaultPrevented || event.ctrlKey || event.metaKey) return;

      let remDx = event.deltaX || 0;
      let remDy = event.deltaY || 0;
      if (event.deltaMode === 1) {
        remDx *= 40;
        remDy *= 40;
      } else if (event.deltaMode === 2) {
        remDx *= element.clientWidth || globalThis.innerWidth;
        remDy *= element.clientHeight || globalThis.innerHeight;
      }
      if (remDx === 0 && remDy === 0) return;

      const path = NativeSmoothScroller.getEventElementPath(event);
      let hitElement = path.length === 0 && element === document.scrollingElement;
      for (const cur of path) {
        if (cur === element) {
          hitElement = true;
          break;
        }
        const style = globalThis.getComputedStyle(cur);
        if (remDy !== 0 && NativeSmoothScroller.isUserScrollableAxis(cur, "y")) {
          const b = getScrollBounds(cur, "y");
          const obY = style.getPropertyValue("overscroll-behavior-y");
          const consumesY = (remDy > 0 && cur.scrollTop < b.max - 0.5) ||
            (remDy < 0 && cur.scrollTop > b.min + 0.5);
          if (consumesY || obY === "contain" || obY === "none") {
            remDy = 0;
          }
        }
        if (remDx !== 0 && NativeSmoothScroller.isUserScrollableAxis(cur, "x")) {
          const b = getScrollBounds(cur, "x");
          const obX = style.getPropertyValue("overscroll-behavior-x");
          const consumesX = (remDx > 0 && cur.scrollLeft < b.max - 0.5) ||
            (remDx < 0 && cur.scrollLeft > b.min + 0.5);
          if (consumesX || obX === "contain" || obX === "none") {
            remDx = 0;
          }
        }
        if (remDx === 0 && remDy === 0) return;
      }
      if (!hitElement) return;

      const yBounds = getScrollBounds(element, "y");
      const xBounds = getScrollBounds(element, "x");
      const canMoveY = remDy !== 0 && NativeSmoothScroller.isUserScrollableAxis(element, "y") &&
        ((remDy > 0 && element.scrollTop < yBounds.max - 0.5) ||
          (remDy < 0 && element.scrollTop > yBounds.min + 0.5));
      const canMoveX = remDx !== 0 && NativeSmoothScroller.isUserScrollableAxis(element, "x") &&
        ((remDx > 0 && element.scrollLeft < xBounds.max - 0.5) ||
          (remDx < 0 && element.scrollLeft > xBounds.min + 0.5));
      if (!canMoveX && !canMoveY) return;

      if (event.cancelable && typeof element.scrollBy === "function") {
        // Atomically cancel the programmatic smooth scroll and apply this first wheel delta so
        // Chromium's compositor wheel scroll cannot race with a main-thread cancel commit.
        event.preventDefault();
        NativeSmoothScroller.reset();
        element.scrollBy({
          left: canMoveX ? remDx : 0,
          top: canMoveY ? remDy : 0,
          behavior: "instant",
        });
        return;
      }
    } else if (event && event.type === "touchstart") {
      const path = NativeSmoothScroller.getEventElementPath(event);
      if (path.length > 0 && !path.includes(element)) return;
    }

    const cancelOpts = { behavior: "instant" };
    if (axes.x || snapAxis === "x") cancelOpts.left = element.scrollLeft;
    if (axes.y || snapAxis === "y") cancelOpts.top = element.scrollTop;
    NativeSmoothScroller.reset();
    if (typeof element.scrollTo === "function") {
      element.scrollTo(cancelOpts);
    }
  },

  attachListeners(element) {
    const target = getScrollEventTarget(element);
    if (!this.scrollEndBinding || this.scrollEndBinding.target !== target) {
      if (this.scrollEndBinding) {
        this.scrollEndBinding.target.removeEventListener(
          "scrollend",
          this.scrollEndBinding.listener,
        );
      }
      const listener = () => {
        if (!this.active) return;
        const activeElement = this.active.element;
        if (getScrollEventTarget(activeElement) !== target) return;

        const now = performance.now();
        const latestIssuedAt = Math.max(
          this.active.axes.x?.lastIssuedAt || 0,
          this.active.axes.y?.lastIssuedAt || 0,
          this.active.snapIssuedAt || 0,
        );
        const snapDir = this.active.snapAxis;
        let stillInFlight = false;
        if (snapDir != null) {
          const cur = activeElement[scrollProperties[snapDir].axisName];
          stillInFlight = Math.abs(cur - this.active.snapStartPos) <= 2;
        } else {
          const xDone = !this.active.axes.x ||
            Math.abs(this.active.axes.x.targetPos - activeElement.scrollLeft) <= 2;
          const yDone = !this.active.axes.y ||
            Math.abs(this.active.axes.y.targetPos - activeElement.scrollTop) <= 2;
          stillInFlight = !(xDone && yDone);
        }

        // Ignore stale scrollend queued by a synchronous +/-1px doesScroll probe right before this
        // smooth scroll started.
        if (
          stillInFlight &&
          (this.probePendingTarget === target ||
            (now - latestIssuedAt) < this.STALE_SCROLLEND_GRACE_MS)
        ) {
          if (this.probePendingTarget === target) {
            this.probePendingTarget = null;
          }
          return;
        }
        this.probePendingTarget = null;

        // Drain queued steps on scroll-snap containers (either next snap step or orthogonal free
        // scroll queued while a snap animation was in flight).
        while (this.active.pendingSnapSteps.length > 0) {
          const next = this.active.pendingSnapSteps.shift();
          const cur = activeElement[scrollProperties[next.direction].axisName];
          const { min, max } = getScrollBounds(activeElement, next.direction);
          const sign = getSign(next.amount);
          if (next.freeTarget != null) {
            const targetPos = Math.max(min, Math.min(max, next.freeTarget));
            if (Math.abs(targetPos - cur) > 0.5 && typeof activeElement.scrollTo === "function") {
              this.active.snapAxis = null;
              this.active.snapSign = 0;
              this.active.axes[next.direction] = {
                startPos: cur,
                targetPos,
                lastIssuedAt: now,
              };
              activeElement.scrollTo({ [next.prop]: targetPos, behavior: "smooth" });
              return;
            }
          } else {
            const canAdvance = (sign > 0 && cur < max - 0.5) || (sign < 0 && cur > min + 0.5);
            if (canAdvance && typeof activeElement.scrollBy === "function") {
              this.active.snapAxis = next.direction;
              this.active.snapSign = sign;
              this.active.snapStartPos = cur;
              this.active.snapIssuedAt = now;
              activeElement.scrollBy({ [next.prop]: next.amount, behavior: "smooth" });
              return;
            }
          }
        }

        this.active = null;
        this.detachListeners();
        checkVisibility(activeElement);
      };
      target.addEventListener("scrollend", listener, { passive: true });
      this.scrollEndBinding = { target, listener };
    }
    if (!this.interruptListenersInstalled) {
      globalThis.addEventListener("wheel", this.onUserScrollInterrupt, {
        capture: false,
        passive: false,
      });
      globalThis.addEventListener("touchstart", this.onUserScrollInterrupt, {
        capture: true,
        passive: true,
      });
      this.interruptListenersInstalled = true;
    }
  },

  reset() {
    this.active = null;
    this.probePendingTarget = null;
    this.brakeToken += 1;
    this.brakeElement = null;
    this.detachListeners();
  },

  cancel(element = null) {
    if (this.brakeElement && (!element || this.brakeElement === element)) {
      this.brakeToken += 1;
      this.brakeElement = null;
    }
    if (!this.active) return;
    if (element && this.active.element !== element) return;
    const { element: activeElement, axes, snapAxis } = this.active;
    const cancelOpts = { behavior: "instant" };
    if (axes.x || snapAxis === "x") cancelOpts.left = activeElement.scrollLeft;
    if (axes.y || snapAxis === "y") cancelOpts.top = activeElement.scrollTop;
    this.reset();
    if (typeof activeElement.scrollTo === "function") {
      activeElement.scrollTo(cancelOpts);
    }
  },

  brake() {
    if (!this.active) return;
    const { element, axes, snapAxis } = this.active;
    const brakeOpts = { behavior: "instant" };
    if (axes.x || snapAxis === "x") brakeOpts.left = element.scrollLeft;
    if (axes.y || snapAxis === "y") brakeOpts.top = element.scrollTop;
    this.active = null;
    this.probePendingTarget = null;
    this.detachListeners();
    const token = ++this.brakeToken;
    this.brakeElement = element;
    if (typeof element.scrollTo === "function") {
      element.scrollTo(brakeOpts);
    }
    checkVisibility(element);
    requestAnimationFrame(() => {
      if (this.brakeToken !== token || this.active) return;
      this.brakeElement = null;
      if (typeof element.scrollTo === "function") {
        element.scrollTo(brakeOpts);
      }
      checkVisibility(element);
    });
  },

  isAxisActive(element, direction, now = performance.now()) {
    if (!this.active || this.active.element !== element) {
      return false;
    }
    const axis = this.active.axes[direction];
    if (!axis) {
      return false;
    }
    if ((now - axis.lastIssuedAt) >= this.ACTIVE_WINDOW_MS) {
      return false;
    }
    const currentPos = element[scrollProperties[direction].axisName];
    if (Math.abs(axis.targetPos - currentPos) <= 1) {
      return false;
    }
    const minPos = Math.min(axis.startPos, axis.targetPos) - 2;
    const maxPos = Math.max(axis.startPos, axis.targetPos) + 2;
    return currentPos >= minPos && currentPos <= maxPos;
  },

  isElementActive(element, now = performance.now()) {
    if (!this.active || this.active.element !== element) {
      return false;
    }
    if (this.isAxisActive(element, "x", now) || this.isAxisActive(element, "y", now)) {
      return true;
    }
    return this.active.snapAxis != null && (now - this.active.snapIssuedAt) < this.ACTIVE_WINDOW_MS;
  },

  hasActiveOrthogonalAxis(element, direction, now = performance.now()) {
    const otherDirection = direction === "x" ? "y" : "x";
    if (this.isAxisActive(element, otherDirection, now)) {
      return true;
    }
    return Boolean(
      this.active && this.active.element === element &&
        this.active.snapAxis === otherDirection &&
        (now - this.active.snapIssuedAt) < this.ACTIVE_WINDOW_MS,
    );
  },

  getQueuedFreeTarget(element, direction, now = performance.now()) {
    if (
      !this.active || this.active.element !== element ||
      this.active.pendingSnapSteps.length === 0
    ) {
      return null;
    }
    const latestIssuedAt = Math.max(
      this.active.axes.x?.lastIssuedAt || 0,
      this.active.axes.y?.lastIssuedAt || 0,
      this.active.snapIssuedAt || 0,
    );
    if ((now - latestIssuedAt) >= this.ACTIVE_WINDOW_MS) {
      return null;
    }
    for (let i = this.active.pendingSnapSteps.length - 1; i >= 0; i--) {
      const step = this.active.pendingSnapSteps[i];
      if (step.direction === direction && step.freeTarget != null) {
        return step.freeTarget;
      }
    }
    return null;
  },

  canContinueOn(element, direction, signedAmount) {
    const now = performance.now();
    if (!usesNativeSmoothScroll() || !this.isElementActive(element, now)) {
      return false;
    }
    const sign = getSign(signedAmount);
    if (!sign) return false;
    const currentPos = element[scrollProperties[direction].axisName];
    const { min, max } = getScrollBounds(element, direction);
    if (sign > 0 && currentPos < max) return true;
    if (sign < 0 && currentPos > min) return true;
    // Allow opposite-direction input to brake/cancel an in-flight animation (or a queued free-axis
    // step on a mixed snap container) even before the browser reports movement away from min/max.
    if (
      this.active.snapAxis === direction &&
      this.active.snapSign !== sign &&
      (now - this.active.snapIssuedAt) < this.ACTIVE_WINDOW_MS
    ) {
      return true;
    }
    if (this.isAxisActive(element, direction, now)) {
      const axis = this.active.axes[direction];
      if (getSign(axis.targetPos - currentPos) !== sign) {
        return true;
      }
    }
    const queuedFreeTarget = this.getQueuedFreeTarget(element, direction, now);
    if (queuedFreeTarget != null && getSign(queuedFreeTarget - currentPos) !== sign) {
      return true;
    }
    return false;
  },

  scroll(element, direction, amount, { isAbsolute = false } = {}) {
    if (typeof element.scrollTo !== "function") {
      return { handled: false, started: false };
    }
    const sign = getSign(amount);
    if (!sign) {
      return { handled: true, started: false };
    }
    const axisName = scrollProperties[direction].axisName;
    const prop = direction === "x" ? "left" : "top";
    const otherDirection = direction === "x" ? "y" : "x";
    const otherProp = otherDirection === "x" ? "left" : "top";
    const now = performance.now();
    const currentPos = element[axisName];
    const { min, max } = getScrollBounds(element, direction);

    // Directional scrollBy preserves CSS scroll-snap advancement on mandatory snap containers;
    // rapid same-direction taps queue onto scrollend so the in-flight snap is not cancelled early.
    if (
      !isAbsolute && hasScrollSnapOnAxis(element, direction) &&
      typeof element.scrollBy === "function"
    ) {
      const sameSnapInFlight = this.active && this.active.element === element &&
        this.active.snapAxis === direction &&
        (now - this.active.snapIssuedAt) < this.ACTIVE_WINDOW_MS;
      if ((sign > 0 && currentPos >= max - 0.5) || (sign < 0 && currentPos <= min + 0.5)) {
        if (sameSnapInFlight && this.active.snapSign !== sign) {
          const orthogonalSteps = this.active.pendingSnapSteps.filter(
            (step) => step.direction !== direction,
          );
          if (orthogonalSteps.length === 0) {
            this.brake();
            return { handled: true, started: false };
          }
          // Brake the cancelled snap axis while running any queued orthogonal free-axis step.
          const next = orthogonalSteps.shift();
          const nextCur = element[scrollProperties[next.direction].axisName];
          const nextBounds = getScrollBounds(element, next.direction);
          const nextTarget = Math.max(nextBounds.min, Math.min(nextBounds.max, next.freeTarget));
          this.brakeToken += 1;
          this.brakeElement = null;
          if (Math.abs(nextTarget - nextCur) > 0.5) {
            this.active = {
              element,
              axes: {
                x: next.direction === "x"
                  ? { startPos: nextCur, targetPos: nextTarget, lastIssuedAt: now }
                  : null,
                y: next.direction === "y"
                  ? { startPos: nextCur, targetPos: nextTarget, lastIssuedAt: now }
                  : null,
              },
              snapAxis: null,
              snapSign: 0,
              snapStartPos: 0,
              snapIssuedAt: 0,
              pendingSnapSteps: orthogonalSteps,
            };
            this.attachListeners(element);
            element.scrollTo({ [prop]: currentPos, [next.prop]: nextTarget, behavior: "smooth" });
            return { handled: true, started: true };
          }
          this.brake();
          return { handled: true, started: false };
        }
        checkVisibility(element);
        return { handled: true, started: false };
      }
      if (sameSnapInFlight && this.active.snapSign === sign) {
        this.active.pendingSnapSteps.push({ prop, amount, direction });
        this.active.snapIssuedAt = now;
        return { handled: true, started: true };
      }
      const preservedOtherAxis = this.isAxisActive(element, otherDirection, now)
        ? this.active.axes[otherDirection]
        : null;
      const pendingSnapSteps = (this.active && this.active.element === element)
        ? (sameSnapInFlight
          ? this.active.pendingSnapSteps.filter((step) => step.direction !== direction)
          : this.active.pendingSnapSteps.slice())
        : [];
      if (preservedOtherAxis) {
        const otherCur = element[scrollProperties[otherDirection].axisName];
        pendingSnapSteps.unshift({
          prop: otherProp,
          amount: preservedOtherAxis.targetPos - otherCur,
          direction: otherDirection,
          freeTarget: preservedOtherAxis.targetPos,
        });
      }
      this.brakeToken += 1;
      this.brakeElement = null;
      this.active = {
        element,
        axes: { x: null, y: null },
        snapAxis: direction,
        snapSign: sign,
        snapStartPos: currentPos,
        snapIssuedAt: now,
        pendingSnapSteps,
      };
      this.attachListeners(element);
      element.scrollBy({ [prop]: amount, behavior: "smooth" });
      checkVisibility(element);
      return { handled: true, started: true };
    }

    // If an orthogonal scroll-snap animation is currently in flight on this same element, queue the
    // free-axis scroll onto scrollend (accumulating relative to the last queued target on this
    // axis) BEFORE checking currentPos boundary so sequences like `ljk` and `ljlj` work cleanly.
    if (
      !isAbsolute && this.active && this.active.element === element &&
      this.active.snapAxis === otherDirection &&
      (now - this.active.snapIssuedAt) < this.ACTIVE_WINDOW_MS
    ) {
      const steps = this.active.pendingSnapSteps;
      const prevQueued = this.getQueuedFreeTarget(element, direction, now);
      const queuedBase = prevQueued != null ? prevQueued : currentPos;
      const queuedTarget = Math.max(min, Math.min(max, queuedBase + amount));
      const last = steps.length > 0 ? steps[steps.length - 1] : null;
      if (last && last.freeTarget != null && last.direction === direction) {
        last.freeTarget = queuedTarget;
      } else if (Math.abs(queuedTarget - queuedBase) > 0.5) {
        steps.push({
          prop,
          amount,
          direction,
          freeTarget: queuedTarget,
        });
      }
      this.active.snapIssuedAt = now;
      return { handled: true, started: true };
    }

    const hasActive = this.isAxisActive(element, direction, now);
    const prevAxis = hasActive ? this.active.axes[direction] : null;
    const basePos = (!isAbsolute && prevAxis && getSign(prevAxis.targetPos - currentPos) === sign)
      ? prevAxis.targetPos
      : currentPos;

    const nextTarget = Math.max(min, Math.min(max, basePos + amount));
    const preservedPendingSteps = (!isAbsolute && this.active && this.active.element === element)
      ? this.active.pendingSnapSteps
      : [];
    if (Math.abs(nextTarget - currentPos) <= 0.5) {
      if (
        hasActive && !this.isAxisActive(element, otherDirection, now) &&
        preservedPendingSteps.length === 0
      ) {
        this.brake();
        return { handled: true, started: false };
      }
      if (!hasActive) {
        checkVisibility(element);
        return { handled: true, started: false };
      }
    }

    const preservedOtherAxis = this.isAxisActive(element, otherDirection, now)
      ? this.active.axes[otherDirection]
      : null;

    this.brakeToken += 1;
    this.brakeElement = null;
    this.active = {
      element,
      axes: {
        x: direction === "x"
          ? { startPos: currentPos, targetPos: nextTarget, lastIssuedAt: now }
          : preservedOtherAxis,
        y: direction === "y"
          ? { startPos: currentPos, targetPos: nextTarget, lastIssuedAt: now }
          : preservedOtherAxis,
      },
      snapAxis: null,
      snapSign: 0,
      snapStartPos: 0,
      snapIssuedAt: 0,
      pendingSnapSteps: preservedPendingSteps,
    };
    this.attachListeners(element);

    const scrollOpts = { [prop]: nextTarget, behavior: "smooth" };
    if (preservedOtherAxis) {
      scrollOpts[otherProp] = preservedOtherAxis.targetPos;
    }
    element.scrollTo(scrollOpts);
    checkVisibility(element);
    return { handled: true, started: true };
  },
};

const shouldUseNativeSmoothScroll = function (
  element,
  direction,
  continuous,
  { isAbsolute = false, isPageScroll = false } = {},
) {
  if (!usesNativeSmoothScroll()) return false;
  if (Scroller.isNativeSmoothScrollHost()) return true;
  if (isAbsolute || isPageScroll || !continuous) return true;
  if (hasScrollSnapOnAxis(element, direction)) return true;
  if (NativeSmoothScroller.hasActiveOrthogonalAxis(element, direction)) return true;
  return false;
};

// How scrolling is handled by CoreScroller.
//   - For jump scrolling, the entire scroll happens immediately.
//   - For page/large-jump scrolls (d/u/full-page), absolute jumps (gg/G/zH/zL), non-continuous
//     scrolls (scrollIntoView), CSS scroll-snap containers, active orthogonal native scrolls on the
//     same element, and known heavy-jank hosts (Pinterest), we delegate to the browser's compositor
//     via NativeSmoothScroller (`scrollTo({ behavior: "smooth" })`), handing off held keys to rAF
//     cruise after the initial smooth tap window.
//   - For normal continuous small-step scrolls (j/k/h/l) on generic non-snap containers, we run a
//     single-engine time-normalized, clamped-elapsed rAF cruise directly from millisecond 0 so taps
//     finish exact step distance, rapid taps accumulate cleanly, and holds ramp monotonically with
//     zero two-stage velocity valley, chaining cleanly onto parent scrollers and stopping
//     immediately on keyup/blur.

// CoreScroller contains the core function (scroll) and logic for relative scrolls. All scrolls are
// ultimately translated to relative scrolls. CoreScroller is not exported.
const CoreScroller = {
  resetEpoch: 0,
  elementTakeoverEpochs: new WeakMap(),

  init() {
    this.time = 0;
    this.resetEpoch += 1;
    this.elementTakeoverEpochs = new WeakMap();
    this.lastEvent = this.keyDownKey = null;
    this.pendingHold = null;
    this.cruising = null;
    this.holdCancelListener = null;
    this.installCancelEventListener();
  },

  getElementEpoch(element) {
    return this.elementTakeoverEpochs.get(element) || 0;
  },

  invalidateElementCruises(element) {
    this.elementTakeoverEpochs.set(element, this.getElementEpoch(element) + 1);
  },

  cancelPendingHold() {
    if (this.pendingHold != null) {
      clearTimeout(this.pendingHold.timerId);
      this.pendingHold = null;
    }
    if (!this.cruising) {
      this.removeHoldCancelListener();
    }
  },

  stopActiveCruise() {
    let braked = false;
    if (this.cruising != null) {
      const cruisingElement = this.cruising.element;
      this.cruising = null;
      if (
        NativeSmoothScroller.active &&
        NativeSmoothScroller.active.element === cruisingElement
      ) {
        NativeSmoothScroller.brake();
        braked = true;
      }
    }
    this.removeHoldCancelListener();
    return braked;
  },

  removeHoldCancelListener() {
    if (this.holdCancelListener != null) {
      handlerStack.remove(this.holdCancelListener);
      this.holdCancelListener = null;
    }
  },

  ensureHoldCancelListener() {
    if (this.holdCancelListener == null) {
      this.holdCancelListener = this.installCancelEventListener();
    }
  },

  promotePendingHold(expectedTime = null) {
    const hold = this.pendingHold;
    if (!hold) return;
    if (expectedTime != null && hold.activationTime !== expectedTime) return;
    clearTimeout(hold.timerId);
    this.pendingHold = null;
    if (this.time !== hold.activationTime || this.keyDownKey == null) {
      this.removeHoldCancelListener();
      return;
    }
    this.cruising = {
      element: hold.element,
      direction: hold.direction,
      activationTime: hold.activationTime,
    };
    this.startCruise(hold.element, hold.direction, hold.amount, hold.activationTime);
  },

  reset() {
    this.cancelPendingHold();
    this.cruising = null;
    this.removeHoldCancelListener();
    this.keyDownKey = null;
    this.lastEvent = null;
    this.time += 1;
    this.resetEpoch += 1;
  },

  // This installs listeners for events which should cancel smooth scrolling.
  installCancelEventListener() {
    // NOTE(smblott) With extreme keyboard configurations, Chrome sometimes does not get a keyup
    // event for every keydown, in which case tapping "j" scrolls indefinitely. This appears to be a
    // Chrome/OS/XOrg bug of some kind. See #1549.
    return handlerStack.push({
      _name: "scroller/track-key-status",
      keydown: (event) => {
        return handlerStack.alwaysContinueBubbling(() => {
          const isSameKeyRepeat = event.repeat && event.code === this.keyDownKey;
          this.keyDownKey = event.code;
          if (!event.repeat) {
            this.cancelPendingHold();
            this.stopActiveCruise();
            this.time += 1;
          } else if (isSameKeyRepeat && this.pendingHold != null) {
            this.promotePendingHold();
          }
          this.lastEvent = event;
        });
      },
      keyup: (event) => {
        return handlerStack.alwaysContinueBubbling(() => {
          if (event.code === this.keyDownKey) {
            this.cancelPendingHold();
            this.stopActiveCruise();
            this.keyDownKey = null;
            this.lastEvent = null;
            this.time += 1;
          }
        });
      },
      blur: (event) => {
        return handlerStack.alwaysContinueBubbling(() => {
          if (event.target === window) {
            this.cancelPendingHold();
            const braked = this.stopActiveCruise();
            this.keyDownKey = null;
            this.lastEvent = null;
            this.time += 1;
            if (!braked && NativeSmoothScroller.active != null) {
              NativeSmoothScroller.reset();
            }
          }
        });
      },
    });
  },

  // Return true if CoreScroller would not initiate a new scroll right now.
  wouldNotInitiateScroll() {
    return Boolean(this.lastEvent && this.lastEvent.repeat && Settings.get("smoothScroll"));
  },

  // Calibration fudge factors for continuous scrolling. The calibration value starts at 1.0. We
  // then increase it (until it exceeds @maxCalibration) if we guess that the scroll is too slow, or
  // decrease it (until it is less than @minCalibration) if we guess that the scroll is too fast.
  // The cutoff point for which guess we make is @calibrationBoundary. We require: 0
  // < @minCalibration <= 1 <= @maxCalibration.
  // Controls how much we're willing to slow scrolls down; smaller means more slow down.
  minCalibration: 0.5,
  // Controls how much we're willing to speed scrolls up; bigger means more speed up.
  maxCalibration: 1.6,
  // Boundary between scrolls which are considered too slow, or too fast.
  calibrationBoundary: 150,

  scheduleHoldCruise(element, direction, amount, activationTime) {
    this.cancelPendingHold();
    const holdDelayMs = Math.abs(amount) >= 200
      ? HOLD_CRUISE_DELAY_LONG_MS
      : HOLD_CRUISE_DELAY_SHORT_MS;
    this.ensureHoldCancelListener();
    const timerId = setTimeout(() => this.promotePendingHold(activationTime), holdDelayMs);
    this.pendingHold = { element, direction, amount, activationTime, timerId };
  },

  startCruise(
    element,
    direction,
    amount,
    activationTime,
    { finishTapDistance = false, listenForCancel = true } = {},
  ) {
    const myKeyIsStillDown = () => (this.time === activationTime) && this.keyDownKey != null;
    const sign = getSign(amount);
    const absAmount = Math.abs(amount);
    const duration = Math.max(100, 20 * Math.log(absAmount));

    const startResetEpoch = this.resetEpoch;
    let elementEpoch = this.getElementEpoch(element);
    let totalDelta = 0;
    let totalElapsed = finishTapDistance ? 0.0 : 75.0;
    let calibration = (!finishTapDistance && absAmount > this.calibrationBoundary)
      ? this.minCalibration
      : 1.0;
    let previousTimestamp = null;
    let pending = 0;
    if (listenForCancel) {
      this.ensureHoldCancelListener();
    }

    const finish = () => {
      if (this.cruising && this.cruising.activationTime === activationTime) {
        this.cruising = null;
      }
      if (listenForCancel && this.time === activationTime) {
        this.removeHoldCancelListener();
      }
      return checkVisibility(element);
    };

    const animate = (timestamp) => {
      if (
        this.resetEpoch !== startResetEpoch ||
        this.getElementEpoch(element) !== elementEpoch
      ) {
        return finish();
      }
      if (!myKeyIsStillDown() && (!finishTapDistance || totalDelta >= absAmount)) {
        return finish();
      }
      if (previousTimestamp == null) {
        previousTimestamp = timestamp;
        return requestAnimationFrame(animate);
      }
      const rawElapsed = timestamp - previousTimestamp;
      if (rawElapsed <= 0) {
        return requestAnimationFrame(animate);
      }
      previousTimestamp = timestamp;

      // Clamp frame delta so an occasional main-thread stall never causes a huge teleport jump.
      const elapsed = Math.min(rawElapsed, MAX_CRUISE_FRAME_MS);
      totalElapsed += elapsed;

      if (
        myKeyIsStillDown() && (75 <= totalElapsed) &&
        (this.minCalibration <= calibration && calibration <= this.maxCalibration)
      ) {
        const frameScale = elapsed / 16.6667;
        if ((1.05 * calibration * absAmount) < this.calibrationBoundary) {
          calibration = Math.min(this.maxCalibration, calibration * Math.pow(1.05, frameScale));
        } else if (this.calibrationBoundary < (0.95 * calibration * absAmount)) {
          calibration = Math.max(this.minCalibration, calibration * Math.pow(0.95, frameScale));
        }
      }

      pending += absAmount * (elapsed / duration) * calibration;
      const unit = (globalThis.devicePixelRatio || 1) >= 2 ? 0.5 : 1;
      let step = Math.floor(pending / unit) * unit;
      if (!myKeyIsStillDown()) {
        if (!finishTapDistance) {
          return finish();
        }
        step = Math.max(0, Math.min(step, absAmount - totalDelta));
      }

      if (step < unit) {
        if (finishTapDistance && !myKeyIsStillDown() && (absAmount - totalDelta) < unit) {
          const rem = absAmount - totalDelta;
          if (rem > 0) performScroll(element, direction, sign * rem);
          return finish();
        }
        return requestAnimationFrame(animate);
      }
      pending -= step;

      if (NativeSmoothScroller.active && NativeSmoothScroller.active.element === element) {
        NativeSmoothScroller.reset();
      }
      if (performScroll(element, direction, sign * step)) {
        totalDelta += step;
        if (finishTapDistance && !myKeyIsStillDown() && totalDelta >= absAmount) {
          return finish();
        }
        return requestAnimationFrame(animate);
      }
      if (myKeyIsStillDown()) {
        const nextElement = findScrollableElement(element, direction, amount, 1);
        if (canChainScroll(element, nextElement, direction)) {
          NativeSmoothScroller.cancel(nextElement);
          if (performScroll(nextElement, direction, sign * step)) {
            element = nextElement;
            elementEpoch = this.getElementEpoch(nextElement);
            if (this.cruising && this.cruising.activationTime === activationTime) {
              this.cruising.element = nextElement;
            }
            totalDelta += step;
            return requestAnimationFrame(animate);
          }
        }
      }
      return finish();
    };

    requestAnimationFrame(animate);
  },

  // Scroll element by a relative amount (a number) in some direction.
  scroll(
    element,
    direction,
    amount,
    continuous,
    { isAbsolute = false, isPageScroll = false } = {},
  ) {
    if (continuous == null) continuous = true;
    if (!amount) {
      if (isAbsolute) {
        this.invalidateElementCruises(element);
        NativeSmoothScroller.cancel(element);
      }
      return;
    }

    if (!Settings.get("smoothScroll")) {
      // Jump scrolling.
      this.invalidateElementCruises(element);
      NativeSmoothScroller.cancel(element);
      performScroll(element, direction, amount);
      checkVisibility(element);
      return;
    }

    // We don't activate new scrolls on keyboard repeats; continuous hold-cruise handles repeats.
    if (this.lastEvent != null ? this.lastEvent.repeat : undefined) {
      return;
    }

    if (shouldUseNativeSmoothScroll(element, direction, continuous, { isAbsolute, isPageScroll })) {
      this.cancelPendingHold();
      const result = NativeSmoothScroller.scroll(element, direction, amount, { isAbsolute });
      if (result.handled) {
        this.invalidateElementCruises(element);
        if (continuous && result.started && this.keyDownKey != null) {
          const activationTime = ++this.time;
          this.scheduleHoldCruise(element, direction, amount, activationTime);
        }
        return;
      }
    }

    this.cancelPendingHold();
    NativeSmoothScroller.cancel(element);
    const activationTime = ++this.time;
    if (!continuous) {
      ++this.time;
    }
    this.startCruise(element, direction, amount, activationTime, {
      finishTapDistance: true,
      listenForCancel: continuous,
    });
  },
};

// Scroller contains the two main scroll functions which are used by clients.
const Scroller = {
  init() {
    const handler = { _name: "scroller/active-element" };
    // Only Chrome has a DOMActivate event. On Firefox, we must listen for click. See #3287.
    const eventName = Utils.isFirefox() ? "click" : "DOMActivate";
    handler[eventName] = (event) =>
      handlerStack.alwaysContinueBubbling(function () {
        // If event.path is present, the true event taget (potentially inside a Shadow DOM inside
        // event.target) can be found as its first element.
        // NOTE(mrmr1993): event.path has been renamed to event.deepPath in the spec, but this
        // change is not yet implemented by Chrome.
        const path = event.deepPath || event.path;
        return activatedElement = path ? path[0] : event.target;
      });
    handlerStack.push(handler);
    CoreScroller.init();
    this.reset();
  },

  isNativeSmoothScrollHost(hostname = globalThis.location?.hostname || "") {
    return nativeSmoothScrollHostPattern.test(hostname);
  },

  reset() {
    activatedElement = null;
    CoreScroller.reset();
    NativeSmoothScroller.reset();
  },

  // scroll the active element in :direction by :amount * :factor.
  // :factor is needed because :amount can take on string values, which scrollBy converts to element
  // dimensions.
  scrollBy(direction, amount, factor, continuous) {
    // if this is called before domReady, just use the window scroll function
    if (factor == null) {
      factor = 1;
    }
    if (continuous == null) {
      continuous = true;
    }
    if (!getScrollingElement() && amount instanceof Number) {
      if (direction === "x") {
        globalThis.scrollBy(amount, 0);
      } else {
        globalThis.scrollBy(0, amount);
      }
      return;
    }

    if (!activatedElement) {
      activatedElement = (getScrollingElement() && firstScrollableElement()) ||
        getScrollingElement();
    }
    if (!activatedElement) {
      return;
    }

    // Avoid the expensive scroll calculation if it will not be used. This reduces costs during
    // smooth, continuous scrolls, and is just an optimization.
    if (!CoreScroller.wouldNotInitiateScroll()) {
      deactivateIfOffscreen(getScrollingElement());
      const element = findScrollableElement(activatedElement, direction, amount, factor);
      const elementAmount = factor * getDimension(element, direction, amount);
      return CoreScroller.scroll(element, direction, elementAmount, continuous, {
        isPageScroll: Utils.isString(amount),
      });
    }
  },

  scrollTo(direction, pos) {
    if (!activatedElement) {
      activatedElement = (getScrollingElement() && firstScrollableElement()) ||
        getScrollingElement();
    }
    if (!activatedElement) {
      return;
    }

    if (!CoreScroller.wouldNotInitiateScroll()) {
      deactivateIfOffscreen(getScrollingElement());
      const element = findScrollableElement(activatedElement, direction, pos, 1);
      const amount = getDimension(element, direction, pos) -
        element[scrollProperties[direction].axisName];
      return CoreScroller.scroll(element, direction, amount, false, { isAbsolute: true });
    }
  },

  // Offer scroll targets on either axis, even at an edge or when already active.
  canScroll(element) {
    return ["y", "x"].some((direction) => {
      const { max, viewSize } = scrollProperties[direction];
      return element[max] > element[viewSize] && shouldScroll(element, direction) &&
        (doesScroll(element, direction, 1, 1) || doesScroll(element, direction, -1, 1));
    });
  },

  // Is element scrollable and not the activated element?
  isScrollableElement(element) {
    if (!activatedElement) {
      activatedElement = (getScrollingElement() && firstScrollableElement()) ||
        getScrollingElement();
    }
    return (element !== activatedElement) && isScrollableElement(element);
  },

  // Scroll the top, bottom, left and right of element into view. The is used by visual mode to
  // ensure the focus remains visible.
  scrollIntoView(element) {
    if (!activatedElement) {
      activatedElement = getScrollingElement() && firstScrollableElement();
    }
    const rects = element.getClientRects();
    const rect = rects ? rects[0] : undefined;
    if (rect) {
      // Scroll y axis.
      let amount;
      if (rect.bottom < 0) {
        amount = rect.bottom - Math.min(rect.height, globalThis.innerHeight);
        element = findScrollableElement(element, "y", amount, 1);
        CoreScroller.scroll(element, "y", amount, false);
      } else if (globalThis.innerHeight < rect.top) {
        amount = rect.top + Math.min(rect.height - globalThis.innerHeight, 0);
        element = findScrollableElement(element, "y", amount, 1);
        CoreScroller.scroll(element, "y", amount, false);
      }

      // Scroll x axis.
      if (rect.right < 0) {
        amount = rect.right - Math.min(rect.width, globalThis.innerWidth);
        element = findScrollableElement(element, "x", amount, 1);
        CoreScroller.scroll(element, "x", amount, false);
      } else if (globalThis.innerWidth < rect.left) {
        amount = rect.left + Math.min(rect.width - globalThis.innerWidth, 0);
        element = findScrollableElement(element, "x", amount, 1);
        CoreScroller.scroll(element, "x", amount, false);
      }
    }
  },
};

const getSpecialScrollingElement = function () {
  const selector = specialScrollingElementMap[globalThis.location.host];
  if (selector) {
    return document.querySelector(selector);
  }
};

const specialScrollingElementMap = {
  "twitter.com": "div.permalink-container div.permalink[role=main]",
  "reddit.com": "#overlayScrollContainer",
  "new.reddit.com": "#overlayScrollContainer",
  "www.reddit.com": "#overlayScrollContainer",
  "web.telegram.org": ".MessageList",
};

globalThis.Scroller = Scroller;
