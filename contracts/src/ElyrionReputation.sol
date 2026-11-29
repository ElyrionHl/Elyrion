// SPDX-License-Identifier: MIT
pragma solidity 0.8.26;

/// @notice The ERC-721 reads this registry needs from the identity registry.
interface IIdentityForReputation {
    function ownerOf(uint256 agentId) external view returns (address);
    function getApproved(uint256 agentId) external view returns (address);
    function isApprovedForAll(address owner, address operator) external view returns (bool);
}

/// @title ElyrionReputation
/// @notice ERC-8004 Reputation Registry for agents in the Elyrion identity registry on Elysium. Same external
///         interface, events and rules as the reference ReputationRegistry (v2.0.0): any client except the agent's
///         owner or its approved operators leaves signed fixed-point feedback with optional tags; clients revoke their
///         own feedback; anyone appends responses. Not upgradeable and ownerless: nobody can change or remove feedback.
/// @dev Unaudited. `endpoint`, `feedbackURI` and `feedbackHash` are emitted, not stored, as in the spec.
contract ElyrionReputation {
    struct Feedback {
        int128 value;
        uint8 valueDecimals;
        string tag1;
        string tag2;
        bool isRevoked;
    }

    int128 private constant MAX_ABS_VALUE = 1e38;

    IIdentityForReputation private immutable _identityRegistry;

    /// agentId => client => 1-based feedback index => feedback
    mapping(uint256 => mapping(address => mapping(uint64 => Feedback))) private _feedback;
    /// agentId => client => last feedback index (0 = none)
    mapping(uint256 => mapping(address => uint64)) private _lastIndex;
    /// agentId => client => feedback index => responder => response count
    mapping(uint256 => mapping(address => mapping(uint64 => mapping(address => uint64)))) private _responseCount;
    /// agentId => feedback index => responders seen (for getResponseCount with no responders listed)
    mapping(uint256 => mapping(address => mapping(uint64 => address[]))) private _responders;
    mapping(uint256 => address[]) private _clients;
    mapping(uint256 => mapping(address => bool)) private _isClient;

    event NewFeedback(
        uint256 indexed agentId,
        address indexed clientAddress,
        uint64 feedbackIndex,
        int128 value,
        uint8 valueDecimals,
        string indexed indexedTag1,
        string tag1,
        string tag2,
        string endpoint,
        string feedbackURI,
        bytes32 feedbackHash
    );
    event FeedbackRevoked(uint256 indexed agentId, address indexed clientAddress, uint64 indexed feedbackIndex);
    event ResponseAppended(
        uint256 indexed agentId,
        address indexed clientAddress,
        uint64 feedbackIndex,
        address indexed responder,
        string responseURI,
        bytes32 responseHash
    );

    constructor(address identityRegistry_) {
        require(identityRegistry_ != address(0), "bad identity");
        _identityRegistry = IIdentityForReputation(identityRegistry_);
    }

    function getIdentityRegistry() external view returns (address) {
        return address(_identityRegistry);
    }

    function getVersion() external pure returns (string memory) {
        return "2.0.0";
    }

    // ------------------------------------------------------------------ writes

    function giveFeedback(
        uint256 agentId,
        int128 value,
        uint8 valueDecimals,
        string calldata tag1,
        string calldata tag2,
        string calldata endpoint,
        string calldata feedbackURI,
        bytes32 feedbackHash
    ) external {
        require(valueDecimals <= 18, "too many decimals");
        require(value >= -MAX_ABS_VALUE && value <= MAX_ABS_VALUE, "value too large");
        // ownerOf reverts for an agent that does not exist.
        require(!_isAuthorizedOrOwner(msg.sender, agentId), "Self-feedback not allowed");

        uint64 index = ++_lastIndex[agentId][msg.sender];
        _feedback[agentId][msg.sender][index] =
            Feedback({value: value, valueDecimals: valueDecimals, tag1: tag1, tag2: tag2, isRevoked: false});
        if (!_isClient[agentId][msg.sender]) {
            _isClient[agentId][msg.sender] = true;
            _clients[agentId].push(msg.sender);
        }
        _emitNewFeedback(agentId, index, value, valueDecimals, tag1, tag2, endpoint, feedbackURI, feedbackHash);
    }

    /// @dev Separate frame with memory strings: emitting straight from calldata runs out of stack slots.
    function _emitNewFeedback(
        uint256 agentId,
        uint64 index,
        int128 value,
        uint8 valueDecimals,
        string memory tag1,
        string memory tag2,
        string memory endpoint,
        string memory feedbackURI,
        bytes32 feedbackHash
    ) private {
        emit NewFeedback(
            agentId, msg.sender, index, value, valueDecimals, tag1, tag1, tag2, endpoint, feedbackURI, feedbackHash
        );
    }

    function revokeFeedback(uint256 agentId, uint64 feedbackIndex) external {
        require(feedbackIndex > 0, "index must be > 0");
        require(feedbackIndex <= _lastIndex[agentId][msg.sender], "index out of bounds");
        Feedback storage f = _feedback[agentId][msg.sender][feedbackIndex];
        require(!f.isRevoked, "Already revoked");
        f.isRevoked = true;
        emit FeedbackRevoked(agentId, msg.sender, feedbackIndex);
    }

    function appendResponse(
        uint256 agentId,
        address clientAddress,
        uint64 feedbackIndex,
        string calldata responseURI,
        bytes32 responseHash
    ) external {
        require(feedbackIndex > 0, "index must be > 0");
        require(bytes(responseURI).length > 0, "Empty URI");
        require(feedbackIndex <= _lastIndex[agentId][clientAddress], "index out of bounds");
        if (_responseCount[agentId][clientAddress][feedbackIndex][msg.sender] == 0) {
            _responders[agentId][clientAddress][feedbackIndex].push(msg.sender);
        }
        _responseCount[agentId][clientAddress][feedbackIndex][msg.sender]++;
        emit ResponseAppended(agentId, clientAddress, feedbackIndex, msg.sender, responseURI, responseHash);
    }

    // ------------------------------------------------------------------ reads

    function getLastIndex(uint256 agentId, address clientAddress) external view returns (uint64) {
        return _lastIndex[agentId][clientAddress];
    }

    function getClients(uint256 agentId) external view returns (address[] memory) {
        return _clients[agentId];
    }

    function readFeedback(uint256 agentId, address clientAddress, uint64 feedbackIndex)
        external
        view
        returns (int128 value, uint8 valueDecimals, string memory tag1, string memory tag2, bool isRevoked)
    {
        require(feedbackIndex > 0, "index must be > 0");
        require(feedbackIndex <= _lastIndex[agentId][clientAddress], "index out of bounds");
        Feedback storage f = _feedback[agentId][clientAddress][feedbackIndex];
        return (f.value, f.valueDecimals, f.tag1, f.tag2, f.isRevoked);
    }

    /// @notice Count and average of the listed clients' unrevoked feedback matching the tags (empty tag = any),
    ///         returned at the most common `valueDecimals` among them (ties: the smaller), truncated toward zero.
    function getSummary(uint256 agentId, address[] calldata clientAddresses, string calldata tag1, string calldata tag2)
        external
        view
        returns (uint64 count, int128 summaryValue, uint8 summaryValueDecimals)
    {
        if (clientAddresses.length == 0) revert("clientAddresses required");
        SummaryAcc memory acc;
        acc.filter = _filter(tag1, tag2);
        for (uint256 i; i < clientAddresses.length; i++) {
            _accumulate(agentId, clientAddresses[i], acc);
        }
        if (acc.count == 0) return (0, 0, 0);
        uint8 mode;
        for (uint8 d = 1; d <= 18; d++) {
            if (acc.decimalsSeen[d] > acc.decimalsSeen[mode]) mode = d;
        }
        int256 avgWad = acc.sumWad / int256(uint256(acc.count));
        return (acc.count, int128(avgWad / int256(10 ** (18 - uint256(mode)))), mode);
    }

    struct SummaryAcc {
        TagFilter filter;
        uint64 count;
        int256 sumWad;
        uint64[19] decimalsSeen;
    }

    /// @dev Adds one client's unrevoked, tag-matching feedback to `acc`, each value scaled to 18 decimals.
    function _accumulate(uint256 agentId, address client, SummaryAcc memory acc) private view {
        uint64 last = _lastIndex[agentId][client];
        for (uint64 j = 1; j <= last; j++) {
            Feedback storage f = _feedback[agentId][client][j];
            if (f.isRevoked || !_matches(f, acc.filter)) continue;
            acc.count++;
            acc.decimalsSeen[f.valueDecimals]++;
            acc.sumWad += int256(f.value) * int256(10 ** (18 - uint256(f.valueDecimals)));
        }
    }

    function readAllFeedback(
        uint256 agentId,
        address[] calldata clientAddresses,
        string calldata tag1,
        string calldata tag2,
        bool includeRevoked
    )
        external
        view
        returns (
            address[] memory clients,
            uint64[] memory feedbackIndexes,
            int128[] memory values,
            uint8[] memory valueDecimals,
            string[] memory tag1s,
            string[] memory tag2s,
            bool[] memory revokedStatuses
        )
    {
        address[] memory list = clientAddresses;
        if (list.length == 0) list = _clients[agentId];
        TagFilter memory flt = _filter(tag1, tag2);

        uint256 total;
        for (uint256 i; i < list.length; i++) {
            total += _lastIndex[agentId][list[i]];
        }
        clients = new address[](total);
        feedbackIndexes = new uint64[](total);
        values = new int128[](total);
        valueDecimals = new uint8[](total);
        tag1s = new string[](total);
        tag2s = new string[](total);
        revokedStatuses = new bool[](total);

        uint256 n;
        for (uint256 i; i < list.length; i++) {
            uint64 last = _lastIndex[agentId][list[i]];
            for (uint64 j = 1; j <= last; j++) {
                Feedback storage f = _feedback[agentId][list[i]][j];
                if (!includeRevoked && f.isRevoked) continue;
                if (!_matches(f, flt)) continue;
                clients[n] = list[i];
                feedbackIndexes[n] = j;
                values[n] = f.value;
                valueDecimals[n] = f.valueDecimals;
                tag1s[n] = f.tag1;
                tag2s[n] = f.tag2;
                revokedStatuses[n] = f.isRevoked;
                n++;
            }
        }
        assembly {
            mstore(clients, n)
            mstore(feedbackIndexes, n)
            mstore(values, n)
            mstore(valueDecimals, n)
            mstore(tag1s, n)
            mstore(tag2s, n)
            mstore(revokedStatuses, n)
        }
    }

    /// @notice Responses to one feedback, from the listed responders (all responders when the list is empty).
    function getResponseCount(uint256 agentId, address clientAddress, uint64 feedbackIndex, address[] calldata responders)
        external
        view
        returns (uint64 count)
    {
        address[] memory list = responders;
        if (list.length == 0) list = _responders[agentId][clientAddress][feedbackIndex];
        for (uint256 i; i < list.length; i++) {
            count += _responseCount[agentId][clientAddress][feedbackIndex][list[i]];
        }
    }

    struct TagFilter {
        bytes32 tag1;
        bytes32 tag2;
        bool anyTag1;
        bool anyTag2;
    }

    /// @dev An empty tag matches any value.
    function _filter(string calldata tag1, string calldata tag2) private pure returns (TagFilter memory) {
        return TagFilter({
            tag1: keccak256(bytes(tag1)),
            tag2: keccak256(bytes(tag2)),
            anyTag1: bytes(tag1).length == 0,
            anyTag2: bytes(tag2).length == 0
        });
    }

    function _matches(Feedback storage f, TagFilter memory flt) private view returns (bool) {
        return (flt.anyTag1 || keccak256(bytes(f.tag1)) == flt.tag1) && (flt.anyTag2 || keccak256(bytes(f.tag2)) == flt.tag2);
    }

    function _isAuthorizedOrOwner(address spender, uint256 agentId) internal view returns (bool) {
        address owner = _identityRegistry.ownerOf(agentId);
        return spender == owner || _identityRegistry.getApproved(agentId) == spender
            || _identityRegistry.isApprovedForAll(owner, spender);
    }
}
