import StoreKit
import SwiftUI
import os.log

private let logger = Logger(subsystem: "com.listenai", category: "AppReview")

/// Asks for an App Store review after a success the user has seen: a listen that played to its end, or a cloned voice.
/// Only Apple's own prompt is used. No question before it, no filtering by sentiment (guidelines 5.6.1 and 5.6.3).
@MainActor
final class AppReviewService {
    static let shared = AppReviewService()

    // MARK: - Keys for UserDefaults

    private enum Keys {
        static let lastReviewPromptDate = "appReview_lastPromptDate"
        static let reviewPromptCount = "appReview_promptCount"
        /// Set by earlier versions when the user agreed to review: those users are not asked again.
        static let hasCompletedReview = "appReview_hasCompleted"
    }

    // MARK: - Configuration

    /// Minimum days between review requests
    private let minimumDaysBetweenPrompts = 30

    /// Maximum review requests in app lifetime
    private let maxPrompts = 3

    /// How long the success stays on screen before the request
    private let settleNanoseconds: UInt64 = 1_500_000_000

    // MARK: - State

    /// A success that has not had a request yet (for example, the listen finished while the app was in the background).
    private var successWaiting = false
    private var pendingRequest: Task<Void, Never>?

    private init() {}

    // MARK: - Public API

    /// The user just succeeded: a listen played to its end, or a voice clone was created.
    func recordSuccess() {
        successWaiting = true
        requestReviewIfWaiting()
    }

    /// Call when the app comes to the foreground: asks only if a success is waiting.
    func requestReviewIfWaiting() {
        guard successWaiting, pendingRequest == nil, isDue() else { return }
        pendingRequest = Task {
            try? await Task.sleep(nanoseconds: settleNanoseconds)
            pendingRequest = nil
            guard let scene = UIApplication.shared.connectedScenes
                .first(where: { $0.activationState == .foregroundActive }) as? UIWindowScene else { return }
            successWaiting = false
            recordRequest()
            SKStoreReviewController.requestReview(in: scene)
        }
    }

    // MARK: - Schedule

    private func isDue() -> Bool {
        if UserDefaults.standard.bool(forKey: Keys.hasCompletedReview) { return false }
        if UserDefaults.standard.integer(forKey: Keys.reviewPromptCount) >= maxPrompts { return false }
        if let last = UserDefaults.standard.object(forKey: Keys.lastReviewPromptDate) as? Date {
            let days = Calendar.current.dateComponents([.day], from: last, to: Date()).day ?? 0
            if days < minimumDaysBetweenPrompts { return false }
        }
        return true
    }

    private func recordRequest() {
        let count = UserDefaults.standard.integer(forKey: Keys.reviewPromptCount)
        UserDefaults.standard.set(count + 1, forKey: Keys.reviewPromptCount)
        UserDefaults.standard.set(Date(), forKey: Keys.lastReviewPromptDate)
        // Apple never says whether the prompt was shown, so only the request is recorded.
        logger.info("App Store review requested. Total requests: \(count + 1)")
    }
}
