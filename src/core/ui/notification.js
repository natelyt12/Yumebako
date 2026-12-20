import "./notification.css";
import { Icons } from "/src/core/icon.js";

const NOTIF_ICONS = {
    info: Icons.notifInfo,
    success: Icons.notifSuccess,
    error: Icons.notifError,
    warning: Icons.notifWarning,
};

/**
 * Display a top-center Dynamic Island notification with an icon-only entrance,
 * expand-to-text transition, 5-second progress sweep, and reverse collapse on exit.
 * @param {string} message - The text content to display.
 * @param {"info"|"success"|"error"|"warning"} [type="info"] - The visual style of the notification.
 */
export function showNotification(message, type = "info") {
    let container = document.querySelector(".notification_container");

    if (!container) {
        container = document.createElement("div");
        container.className = "notification_container";
        document.body.appendChild(container);
    }

    const activeNotifications = container.querySelectorAll(".notification:not(.exit)");
    if (activeNotifications.length >= 5) {
        const oldest = activeNotifications[0];
        oldest.classList.add("exit");
        setTimeout(() => {
            if (oldest.parentElement) oldest.remove();
        }, 340);
    }

    const notification = document.createElement("div");
    notification.className = `notification ${type}`;

    const icon = document.createElement("span");
    icon.className = "notification_icon";
    icon.innerHTML = NOTIF_ICONS[type] || NOTIF_ICONS.info;
    notification.appendChild(icon);

    const text = document.createElement("span");
    text.className = "notification_text";
    text.textContent = message;
    notification.appendChild(text);

    const progress = document.createElement("div");
    progress.className = "notification_progress";
    notification.appendChild(progress);

    container.appendChild(notification);

    // Measure unscaled layout width & height (getBoundingClientRect is scaled by entrance keyframe scale(0.72)).
    const expandedWidth = notification.offsetWidth + 2;
    const expandedHeight = notification.offsetHeight;
    if (expandedHeight <= 46) {
        notification.classList.add("is-singleline");
    } else {
        text.style.minWidth = `${text.offsetWidth}px`;
    }
    notification.style.setProperty(
        "--notif-circle-size",
        `${Math.max(38, expandedHeight - 2)}px`,
    );
    notification.classList.add("is-collapsed");
    void notification.offsetWidth;

    let isRemoving = false;
    const expandTimer = setTimeout(() => {
        if (isRemoving || !notification.parentElement) return;
        notification.classList.remove("is-collapsed");
        notification.style.width = `${expandedWidth}px`;
        notification.style.height = `${expandedHeight}px`;
        notification.classList.add("is-running");
    }, 240);

    const finishExit = () => {
        if (!notification.parentElement || notification.classList.contains("exit")) return;
        notification.classList.add("exit");
        setTimeout(() => {
            notification.remove();
            if (container.children.length === 0 && container.parentElement) {
                container.remove();
            }
        }, 340);
    };

    const removeNotification = () => {
        if (isRemoving || !notification.parentElement) return;
        isRemoving = true;
        clearTimeout(expandTimer);

        if (notification.classList.contains("is-collapsed")) {
            finishExit();
            return;
        }

        // Collapse text back to icon-only circle, then exit.
        notification.classList.add("is-collapsed");
        setTimeout(finishExit, 340);
    };

    // Pause on hover
    notification.addEventListener("mouseenter", () => {
        progress.style.animationPlayState = "paused";
    });

    // Resume on leave
    notification.addEventListener("mouseleave", () => {
        progress.style.animationPlayState = "running";
    });

    // Dismiss on click
    notification.addEventListener("click", () => {
        removeNotification();
    });

    progress.addEventListener("animationend", removeNotification);
}
