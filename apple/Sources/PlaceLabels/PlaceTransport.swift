import Foundation

private final class StopRedirects: NSObject, URLSessionTaskDelegate {
    func urlSession(_ session: URLSession, task: URLSessionTask, willPerformHTTPRedirection response: HTTPURLResponse,
                    newRequest request: URLRequest, completionHandler: @escaping (URLRequest?) -> Void) {
        completionHandler(nil)
    }
}

public struct PlaceTransport {
    public var ticket: () async throws -> String
    public var publish: (String, String) async throws -> Void
    public var withdraw: () async throws -> Void

    public init(ticket: @escaping () async throws -> String, publish: @escaping (String, String) async throws -> Void,
                withdraw: @escaping () async throws -> Void) {
        self.ticket = ticket
        self.publish = publish
        self.withdraw = withdraw
    }

    /// endpoint is your host's private HTTPS entry. token must belong to this controller's account.
    public static func authenticated(endpoint: URL, token: @escaping () async throws -> String) throws -> Self {
        guard endpoint.scheme == "https", endpoint.host != nil, endpoint.user == nil, endpoint.password == nil,
              endpoint.query == nil, endpoint.fragment == nil else { throw URLError(.badURL) }
        let config = URLSessionConfiguration.ephemeral
        config.urlCache = nil
        config.httpShouldSetCookies = false
        let session = URLSession(configuration: config, delegate: StopRedirects(), delegateQueue: nil)
        func request(_ url: URL, _ method: String, _ body: [String: String]? = nil) async throws -> Data {
            var request = URLRequest(url: url, cachePolicy: .reloadIgnoringLocalCacheData, timeoutInterval: 20)
            request.httpMethod = method
            request.setValue("Bearer " + (try await token()), forHTTPHeaderField: "Authorization")
            if let body {
                request.httpBody = try JSONEncoder().encode(body)
                request.setValue("application/json", forHTTPHeaderField: "Content-Type")
            }
            try Task.checkCancellation()
            let (data, response) = try await session.data(for: request)
            guard let http = response as? HTTPURLResponse, (200...299).contains(http.statusCode) else {
                throw URLError(.badServerResponse)
            }
            return data
        }
        return Self(ticket: {
            struct Ticket: Decodable { let ticket: String }
            let data = try await request(endpoint.appendingPathComponent("ticket"), "POST")
            return try JSONDecoder().decode(Ticket.self, from: data).ticket
        }, publish: { label, ticket in
            _ = try await request(endpoint, "PUT", ["label": label, "ticket": ticket])
        }, withdraw: { _ = try await request(endpoint, "DELETE") })
    }
}
